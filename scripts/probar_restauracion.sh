#!/usr/bin/env bash
# Prueba de ida y vuelta del respaldo (T-4.3, punto 3): lo mismo que hace `deploy/respaldo/respaldar.sh`
# (pg_dump -Fc → age con llave PÚBLICA), pero con una llave DESECHABLE y sin R2, y después
# `scripts/restaurar.sh` sobre una base temporal nueva.
#
#   scripts/probar_restauracion.sh [--sin-pytest]
#
# Pasos: base de origen con un nombre nuevo → migraciones → semilla → pg_dump -Fc → age → restaurar.sh
# → mismas filas (huella de cada una), mismo catálogo (columnas, índices, disparadores, restricciones y
# funciones) y misma revisión de Alembic → `pytest tests/integration -q` sobre una segunda copia sin filas
# (`--sin-datos`; salvo --sin-pytest). Antes, los rechazos: llave equivocada, archivo dañado, truncado o
# con cola, respaldo sin restaurantes, base que no es temporal, con tablas o con otra conexión abierta,
# base inexistente sin --crear, una dirección completa pegada en PGHOST y una interrupción a la mitad.
#
# Y la vuelta a producción (T-4.37, paso 6), que es lo que promete `deploy/README.md` §8: un respaldo de
# AYER, hecho con el código de ayer y la migración anterior; un despliegue con migración y un día de
# trabajo después; restaurar en una base nueva al lado; `predespliegue.py`; la API contra ella, con
# `/ready` en 200 y el menú de La Ceiba; y las cookies de los teléfonos que seguían abiertos
# (`scripts/dia_perdido.py`). También al revés: un respaldo más nuevo que la imagen que corre. Al
# final, la base de antes está fila por fila como estaba. Y `que_se_perdio.sql` sobre una base de la
# migración 0004, la de v0.2.0, que todavía no tiene aparatos ni aceptaciones.
#
# Requisitos: age, age-keygen, pg_dump, pg_restore, psql y curl; PostgreSQL local con
# `DATABASE_URL_SYNC` (el hook de sesión lo deja listo); y para el paso 6, que el clon traiga el commit
# anterior a la última migración. La llave desechable vive en un directorio temporal y se borra al
# salir: NUNCA es la de Railway ni se imprime. Las bases nuevas se QUEDAN, porque el hook de Bash no deja
# borrar bases ni esquemas; llevan el pid en el nombre para no chocar y el guion dice al final cuántas son.
# Sólo contra un PostgreSQL de esta máquina.
#
# Cada sentencia que falla corta el guion con su mensaje. La última línea impresa es el resumen que se
# pega en docs/plan/perf/restauraciones.md.
set -euo pipefail

RAIZ="$(cd "$(dirname "$0")/.." && pwd)"
cd "$RAIZ"
CON_PYTEST=1
[ "${1:-}" = "--sin-pytest" ] && CON_PYTEST=0

: "${DATABASE_URL_SYNC:?falta DATABASE_URL_SYNC (el hook de sesión la exporta)}"
# Estas tres mandarían a libpq a otro servidor aunque PGHOST diga `localhost`.
for variable in PGHOSTADDR PGSERVICE PGSERVICEFILE; do
  [ -z "${!variable+x}" ] || { echo "probar_restauracion: quita la variable $variable: sólo contra un PostgreSQL de esta máquina" >&2; exit 2; }
done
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
if u.hostname not in {"localhost", "127.0.0.1"} or u.query:
    print("echo 'probar_restauracion: sólo contra un PostgreSQL de esta máquina' >&2; exit 2")
    raise SystemExit
for k, v in (("PGHOST", u.hostname), ("PGPORT", u.port or 5432), ("PGUSER", unquote(u.username or "")), ("PGPASSWORD", unquote(u.password or ""))):
    print(f"export {k}={shlex.quote(str(v))}")
PY
)"
SUFIJO="$$"
ORIGEN="carta_respaldo_origen_${SUFIJO}"
DESTINO="carta_test_restauracion_${SUFIJO}"
psq() { psql --no-psqlrc -X -At -v ON_ERROR_STOP=1 "$@"; }
fallar() { echo "FALLO: $1"; exit 1; }

echo "== 1. base de origen $ORIGEN: migraciones y semilla"
psq -d postgres -c "CREATE DATABASE \"$ORIGEN\" TEMPLATE template0" >/dev/null
DATABASE_URL="postgresql+asyncpg://${PGUSER}:${PGPASSWORD}@${PGHOST}:${PGPORT}/${ORIGEN}" ENTORNO=desarrollo uv run --quiet alembic upgrade head >/dev/null 2>&1
DATABASE_URL="postgresql+asyncpg://${PGUSER}:${PGPASSWORD}@${PGHOST}:${PGPORT}/${ORIGEN}" ENTORNO=desarrollo uv run --quiet python scripts/seed.py >/dev/null 2>&1

conteos() {
  psq -d "$1" -c "SELECT format('%s.%s', table_schema, table_name) || ' ' || (xpath('/row/c/text()', query_to_xml(format('SELECT count(*) AS c FROM %I.%I', table_schema, table_name), false, true, '')))[1]::text FROM information_schema.tables WHERE table_type = 'BASE TABLE' AND table_schema NOT IN ('pg_catalog','information_schema') ORDER BY 1"
}
# La huella de TODAS las filas de TODAS las tablas: ni una nueva, ni una menos, ni una cambiada.
huella_completa() {
  psq -d "$1" -c "SELECT format('SELECT %L || md5(coalesce(string_agg(t::text, chr(10) ORDER BY t::text), %L)) FROM %I.%I t', table_name || ' ', '', table_schema, table_name) FROM information_schema.tables WHERE table_type = 'BASE TABLE' AND table_schema NOT IN ('pg_catalog','information_schema') ORDER BY 1" >"$TMP/huella.sql"
  while IFS= read -r consulta; do psq -d "$1" -c "$consulta" </dev/null; done <"$TMP/huella.sql"
}
# Lo que las filas no dicen: sin un índice, un disparador o una restricción, los conteos y la huella salen
# iguales. PostgreSQL reescribe las conversiones de tipo de un CHECK y de un índice parcial al restaurarlos
# (`'a'::text` por `('a'::character varying)::text`): se comparan sin conversiones, paréntesis ni corchetes.
catalogo() {
  psq -d "$1" <<'SQL'
SELECT regexp_replace(x, '::(text|character varying)|[][() ]', '', 'g') FROM (
  SELECT format('columna: %s.%s %s %s %s', c.relname, a.attname, format_type(a.atttypid, a.atttypmod), a.attnotnull, coalesce(pg_get_expr(d.adbin, d.adrelid), '-')) AS x
    FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
   WHERE c.relkind IN ('r', 'p', 'v', 'm') AND a.attnum > 0 AND NOT a.attisdropped AND c.relnamespace = 'public'::regnamespace
  UNION ALL
  SELECT 'indice: ' || indexname || ' ' || indexdef FROM pg_indexes WHERE schemaname = 'public'
  UNION ALL
  SELECT format('disparador: %s en %s, %s: %s', t.tgname, t.tgrelid::regclass, t.tgenabled, pg_get_triggerdef(t.oid)) FROM pg_trigger t WHERE NOT t.tgisinternal
  UNION ALL
  SELECT format('restriccion: %s en %s, %s: %s', k.conname, k.conrelid::regclass, k.convalidated, pg_get_constraintdef(k.oid)) FROM pg_constraint k WHERE k.connamespace = 'public'::regnamespace
  UNION ALL
  SELECT format('funcion: %s(%s) %s', p.proname, pg_get_function_identity_arguments(p.oid), md5(pg_get_functiondef(p.oid))) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.prokind IN ('f', 'p')
) t ORDER BY x COLLATE "C";
SQL
}
retratar() { huella_completa "$1" >"$TMP/huella_$2"; catalogo "$1" >"$TMP/catalogo_$2"; } # retratar <base> <nombre>
es_igual() { # es_igual <base> <nombre>: la base es, fila por fila y objeto por objeto, la del retrato
  huella_completa "$1" | diff -u "$TMP/huella_$2" - || fallar "$1 no trae las filas de «$2»"
  catalogo "$1" | diff -u "$TMP/catalogo_$2" - || fallar "$1 no trae el catálogo de «$2»"
}
conteos "$ORIGEN" >"$TMP/conteos_origen"
retratar "$ORIGEN" origen
for clase in columna indice disparador restriccion funcion; do
  grep -q "^$clase:" "$TMP/catalogo_origen" || fallar "el retrato del catálogo no trae ninguna línea de «$clase»"
done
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
# La semilla: 22 platillos (ninguno de baja), 8 mesas y 3 personas.
grep -qx '  la-ceiba: 22 platillos, 8 mesas, 3 personas, sin comandas' "$TMP/salida_restaurar" || { echo "FALLO: la salida no dice qué trae cada restaurante"; exit 1; }
conteos "$DESTINO" >"$TMP/conteos_destino"
if diff -u "$TMP/conteos_origen" "$TMP/conteos_destino"; then echo "   conteos idénticos en las $TABLAS tablas"; else echo "FALLO: los conteos difieren"; exit 1; fi
V_ORIGEN="$(psq -d "$ORIGEN" -c 'SELECT version_num FROM alembic_version')"
V_DESTINO="$(psq -d "$DESTINO" -c 'SELECT version_num FROM alembic_version')"
[ "$V_ORIGEN" = "$V_DESTINO" ] || { echo "FALLO: alembic $V_ORIGEN ≠ $V_DESTINO"; exit 1; }
es_igual "$DESTINO" origen
echo "   misma revisión de Alembic ($V_DESTINO), la huella de cada fila y los $(wc -l <"$TMP/catalogo_origen" | tr -d ' ') objetos del catálogo"

echo "== 4. rechazos"
rechaza() { # rechaza <código esperado> <descripción> -- <comando…>
  esperado="$1"; descripcion="$2"; shift 3
  set +e; "$@" >"$TMP/rechazo" 2>&1; codigo=$?; set -e
  if [ "$codigo" = "$esperado" ]; then echo "   ok: $descripcion (código $codigo)"; else echo "FALLO: $descripcion salió con $codigo, esperaba $esperado"; cat "$TMP/rechazo"; exit 1; fi
}
dice() { grep -qF -- "$1" "$TMP/rechazo" || { cat "$TMP/rechazo"; fallar "el rechazo no dice «$1»"; }; }
calla() { ! grep -qF -- "$1" "$TMP/rechazo" || fallar "el rechazo repite lo que no debe: $2"; }
no_existe() { [ -z "$(psq -d postgres -c "SELECT 1 FROM pg_database WHERE datname = '$1'")" ] || fallar "creó la base $1"; }
# Casi todos usan la misma base, que ningún rechazo debe llenar.
RECHAZOS="carta_test_rechazos_${SUFIJO}"
vacia() { [ "$(psq -d "$RECHAZOS" -c "SELECT count(*) FROM pg_class WHERE relnamespace = 'public'::regnamespace")" = 0 ] || fallar "$1 dejó algo en la base"; }
restaurar() { scripts/restaurar.sh --llave "$TMP/llave.txt" "$@"; }
BUENO="$TMP/respaldo.dump.age"
age-keygen -o "$TMP/otra.txt" >/dev/null 2>&1
rechaza 4 "llave equivocada" -- scripts/restaurar.sh --llave "$TMP/otra.txt" --archivo "$BUENO" --base "$RECHAZOS" --crear
no_existe "$RECHAZOS"
rechaza 3 "base que no parece temporal, aunque pida --crear" -- restaurar --archivo "$BUENO" --base "railway_$SUFIJO" --crear
dice "no parece una base temporal"
no_existe "railway_$SUFIJO"
rechaza 2 "nombre de base con otros caracteres" -- restaurar --archivo "$BUENO" --base "carta_restauracion_$SUFIJO\"; SELECT 1; --" --crear
dice "sólo admite letras, dígitos y _"
rechaza 2 "la dirección completa pegada en PGHOST" -- env PGHOST="postgresql://postgres:clave-pegada@algo.example:12345/railway" scripts/restaurar.sh --llave "$TMP/llave.txt" --archivo "$BUENO" --base "$RECHAZOS" --crear
dice "PGHOST no es el nombre de un servidor"
calla "clave-pegada" "la contraseña que venía en PGHOST"
rechaza 2 "la dirección completa pegada en PGPORT" -- env PGPORT="postgres:clave-pegada@algo.example:12345" scripts/restaurar.sh --llave "$TMP/llave.txt" --archivo "$BUENO" --base "$RECHAZOS" --crear
dice "PGPORT no es un puerto"
calla "clave-pegada" "la contraseña que venía en PGPORT"
rechaza 5 "un servidor que no existe" -- env PGHOST=clave-pegada.invalid scripts/restaurar.sh --llave "$TMP/llave.txt" --archivo "$BUENO" --base "$RECHAZOS" --crear
calla "clave-pegada" "lo que venía en PGHOST"
rechaza 5 "un servidor que no contesta" -- env PGPORT=1 scripts/restaurar.sh --llave "$TMP/llave.txt" --archivo "$BUENO" --base "$RECHAZOS" --crear
dice "no pude conectarme al servidor"
no_existe "$RECHAZOS"

cp "$BUENO" "$TMP/danado.dump.age"
printf 'X' | dd of="$TMP/danado.dump.age" bs=1 seek=$((TAMANO / 2)) conv=notrunc 2>/dev/null
rechaza 5 "archivo dañado a la mitad (la transacción única no deja nada)" -- restaurar --archivo "$TMP/danado.dump.age" --base "$RECHAZOS" --crear
dice "la restauración falló"
vacia "el archivo dañado"
head -c $((TAMANO / 2)) "$BUENO" >"$TMP/truncado.dump.age"
rechaza 5 "archivo truncado" -- restaurar --archivo "$TMP/truncado.dump.age" --base "$RECHAZOS"
vacia "el archivo truncado"
# Una base que ya se había vaciado se respalda y se restaura sin un solo error (`$RARA`, sin tablas).
RARA="carta_respaldo_rara_${SUFIJO}"
psq -d postgres -c "CREATE DATABASE \"$RARA\" TEMPLATE template0" >/dev/null
cifrar() { age --recipient "$PUBLICA" --output "$1" 2>/dev/null; }
pg_dump --format=custom --no-password --dbname="$RARA" | cifrar "$TMP/vacio.dump.age"
rechaza 6 "un respaldo hecho cuando la base ya estaba vacía" -- restaurar --archivo "$TMP/vacio.dump.age" --base "$RECHAZOS"
dice "esta copia no trae ningún restaurante"
# Una fila que viola su CHECK: el error de PostgreSQL la trae entera en DETAIL y CONTEXT.
psq -d "$RARA" >/dev/null <<'SQL'
CREATE FUNCTION vale(t text) RETURNS boolean LANGUAGE sql IMMUTABLE AS 'SELECT true';
CREATE TABLE fila (dato text CHECK (vale(dato)));
INSERT INTO fila VALUES (E'dato-de-un-comensal\nsegundo-renglon');
CREATE OR REPLACE FUNCTION vale(t text) RETURNS boolean LANGUAGE sql IMMUTABLE AS 'SELECT false';
SQL
pg_dump --format=custom --no-password --dbname="$RARA" | cifrar "$TMP/fila.dump.age"
rechaza 5 "una fila que la base rechaza" -- restaurar --archivo "$TMP/fila.dump.age" --base "$RECHAZOS"
dice 'violates check constraint'
calla "dato-de-un-comensal" "la fila"
calla "segundo-renglon" "la fila"
vacia "la fila rechazada"
# Se corta la red a la mitad: la sesión de antes sigue abierta, con tablas que nadie más ve todavía.
mkfifo "$TMP/sesion"
psq -d "$RECHAZOS" <"$TMP/sesion" >/dev/null &
OTRA=$!
exec 9>"$TMP/sesion"
echo 'BEGIN; CREATE TABLE restaurante (id int);' >&9
for _ in $(seq 1 50); do
  [ "$(psq -d postgres -c "SELECT count(*) FROM pg_stat_activity WHERE datname = '$RECHAZOS' AND state = 'idle in transaction'")" = 1 ] && break
  timeout 0.2 tail -f /dev/null || true
done
rechaza 3 "otra conexión sigue abierta en la base" -- timeout 30 scripts/restaurar.sh --llave "$TMP/llave.txt" --archivo "$BUENO" --base "$RECHAZOS"
dice "otra conexión sigue abierta"
exec 9>&-
wait "$OTRA"
# Interrumpida mientras `pg_restore` trabaja (aquí, uno que no termina nunca): sale, y no deja procesos ni
# archivos. En segundo plano bash hace que se ignore SIGINT: `env` se lo devuelve, como en una terminal.
printf '#!/bin/sh\necho $$ >"%s"\nexec tail -f /dev/null\n' "$TMP/pid_lento" >"$TMP/pg_restore_lento"
chmod +x "$TMP/pg_restore_lento"
mkdir "$TMP/tmp"
for senal in INT:130 TERM:143; do
  rm -f "$TMP/pid_lento"
  env --default-signal=INT TMPDIR="$TMP/tmp" scripts/restaurar.sh --llave "$TMP/llave.txt" --archivo "$BUENO" --base "$RECHAZOS" --pg-restore "$TMP/pg_restore_lento" >/dev/null 2>&1 &
  INTERRUMPIDA=$!
  for _ in $(seq 1 100); do [ -s "$TMP/pid_lento" ] && break; timeout 0.1 tail -f /dev/null || true; done
  [ -s "$TMP/pid_lento" ] || fallar "la restauración que se iba a interrumpir no llegó a pg_restore"
  kill -"${senal%:*}" "$INTERRUMPIDA"
  codigo=0; wait "$INTERRUMPIDA" || codigo=$?
  [ "$codigo" = "${senal#*:}" ] || fallar "con SIG${senal%:*} salió con $codigo, esperaba ${senal#*:}"
  for _ in $(seq 1 50); do kill -0 "$(cat "$TMP/pid_lento")" 2>/dev/null || break; timeout 0.1 tail -f /dev/null || true; done
  if kill -0 "$(cat "$TMP/pid_lento")" 2>/dev/null; then fallar "SIG${senal%:*} dejó vivo a pg_restore"; fi
  [ -z "$(ls -A "$TMP/tmp")" ] || fallar "SIG${senal%:*} dejó archivos temporales"
  echo "   ok: SIG${senal%:*} la detiene y no deja procesos ni archivos (código $codigo)"
done
vacia "la restauración interrumpida"
# Un archivo con algo de más al final: `pg_restore` ya terminó cuando `age` lo ve. Es la única forma de
# que quede una base llena y no confiable (el volcado se rellena hasta un bloque exacto de age).
pg_dump --format=custom --no-password --dbname="$ORIGEN" --file="$TMP/base.dump"
truncate -s %65536 "$TMP/base.dump"
cifrar "$TMP/cola.dump.age" <"$TMP/base.dump"
rm -f "$TMP/base.dump"
printf 'X' >>"$TMP/cola.dump.age"
rechaza 5 "un archivo cuyo final age no verifica" -- restaurar --archivo "$TMP/cola.dump.age" --base "$RECHAZOS"
dice "age no pudo verificar el archivo completo: la base $RECHAZOS NO es confiable"

rechaza 3 "base que ya tiene tablas" -- restaurar --archivo "$BUENO" --base "$DESTINO"
dice "ya tiene objetos"
rechaza 3 "base inexistente sin --crear" -- restaurar --archivo "$BUENO" --base "carta_test_no_existe_$SUFIJO"
rechaza 2 "llave que no es privada" -- scripts/restaurar.sh --llave scripts/restaurar.sh --archivo "$BUENO" --base "carta_test_no_existe_$SUFIJO"
rechaza 2 "sin llave" -- scripts/restaurar.sh --archivo "$BUENO" --base "carta_test_no_existe_$SUFIJO"
rechaza 2 "fecha sin entorno" -- restaurar --base "carta_test_no_existe_$SUFIJO" --fecha 2026-12-19
# Finales de línea de Windows (Git for Windows hace checkout con CRLF por omisión): el guion se niega
# con un mensaje que apunta a la guía, en vez de fallar en `set -eu`.
sed 's/$/\r/' scripts/restaurar.sh >"$TMP/restaurar_crlf.sh"
rechaza 2 "el guion con finales de línea de Windows (CRLF)" -- sh "$TMP/restaurar_crlf.sh" --llave "$TMP/llave.txt" --archivo "$BUENO" --base "carta_test_no_existe_$SUFIJO" --crear
dice "core.autocrlf=false"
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
# Uno hecho a mano en la misma hora que el de en punto, ya dañado, y dos nombres que no son de un
# respaldo (T-4.50): ninguno puede salir elegido.
cp "$TMP/danado.dump.age" "$TMP/r2/respaldos/staging/2026-12-19T044000Z.dump.age"
cp "$TMP/danado.dump.age" "$TMP/r2/respaldos/staging/2026-12-19T04.dump.age"
cp "$TMP/danado.dump.age" "$TMP/r2/respaldos/staging/copia-2026-12-19T060000Z.dump.age"
export FALSO_R2="$TMP/r2" R2_ENDPOINT=https://invalido.example R2_ACCESS_KEY_ID=x R2_SECRET_ACCESS_KEY=x R2_BUCKET_PRIVADO=cubo
rcl() { PATH="$TMP/bin:$PATH" "$@"; }
# De paso, los valores de conexión como salen de un archivo escrito en Windows: con \r al final. Esta copia,
# sin filas, es la que después usan las pruebas de integración.
ESQUEMA="carta_test_restauracion_esquema_${SUFIJO}"
rechaza 0 "bajar de R2 la fecha 2026-12-18, con PG* escritas en Windows" -- rcl env PGHOST="$PGHOST"$'\r' PGPORT="$PGPORT"$'\r' PGUSER="$PGUSER"$'\r' PGPASSWORD="$PGPASSWORD"$'\r' \
  scripts/restaurar.sh 2026-12-18 --entorno staging --llave "$TMP/llave.txt" --base "$ESQUEMA" --crear --sin-datos
dice "bajando 2026-12-18T040250Z.dump.age"
CON_FILAS="$(conteos "$ESQUEMA" | awk '$2 > 0 && $1 != "public.alembic_version" {print $1}' | tr '\n' ' ')"
[ -z "$CON_FILAS" ] || fallar "--sin-datos dejó filas en: $CON_FILAS"
# El respaldo de una base con su esquema y sin restaurantes: las tablas están, y la copia no sirve.
pg_dump --format=custom --no-password --dbname="$ESQUEMA" | cifrar "$TMP/sin_restaurantes.dump.age"
rechaza 6 "un respaldo con sus tablas y sin restaurantes" -- restaurar --archivo "$TMP/sin_restaurantes.dump.age" --base "carta_test_sin_restaurantes_$SUFIJO" --crear
rechaza 5 "ultimo elige el más reciente (aquí uno dañado) y no restaura nada" -- rcl scripts/restaurar.sh ultimo --entorno staging --llave "$TMP/llave.txt" --base "carta_test_r2_$SUFIJO" --crear --sin-datos
dice "bajando 2026-12-19T050000Z.dump.age"
# El de las 04, otro a mano en esa hora y otro de una hora posterior: con la hora se toma el primero de
# esa hora (§8.6, pasos 5 y 6).
rechaza 0 "con la hora, el primer respaldo de esa hora y no uno posterior" -- rcl scripts/restaurar.sh 2026-12-19T04 --entorno staging --llave "$TMP/llave.txt" --base "carta_test_restauracion_hora_$SUFIJO" --crear --sin-datos
dice "bajando 2026-12-19T040015Z.dump.age"
rechaza 4 "fecha sin respaldo a esa hora" -- rcl scripts/restaurar.sh 2026-12-18T05 --entorno staging --llave "$TMP/llave.txt" --base "carta_test_no_existe_$SUFIJO" --crear
rechaza 4 "fecha sin respaldo" -- rcl scripts/restaurar.sh 2026-12-01 --entorno staging --llave "$TMP/llave.txt" --base "carta_test_no_existe_$SUFIJO" --crear
rechaza 2 "R2 sin credenciales" -- env -u R2_ENDPOINT PATH="$TMP/bin:$PATH" scripts/restaurar.sh ultimo --entorno staging --llave "$TMP/llave.txt" --base "carta_test_no_existe_$SUFIJO"
no_existe "carta_test_no_existe_$SUFIJO"
unset FALSO_R2 R2_ENDPOINT R2_ACCESS_KEY_ID R2_SECRET_ACCESS_KEY R2_BUCKET_PRIVADO
if grep -rq 'AGE-SECRET-KEY' "$TMP/rechazo" "$TMP/salida_restaurar"; then echo "FALLO: se imprimió una llave"; exit 1; fi

PYTEST="omitido"
if [ "$CON_PYTEST" = 1 ]; then
  # Las pruebas de integración suponen una base vacía (37 de ellas fallan sobre la copia completa, que
  # trae la semilla: leen tablas enteras). Se corren sobre la segunda restauración del mismo archivo,
  # `--sin-datos` (esquema y la fila de alembic_version): comprueban que el esquema que trae el respaldo
  # es el que espera el código. Que los datos volvieron lo dijeron los conteos y la huella del paso 3.
  echo "== 5. pytest tests/integration -q sobre $ESQUEMA (restaurada con --sin-datos)"
  URL_ESQUEMA="postgresql://${PGUSER}:${PGPASSWORD}@${PGHOST}:${PGPORT}/${ESQUEMA}"
  T4="$(date +%s.%N)"
  set +e
  ENTORNO=desarrollo TEST_DATABASE_URL="$URL_ESQUEMA" uv run --quiet pytest tests/integration -q -p no:cacheprovider >"$TMP/pytest.txt" 2>&1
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
    DOMINIO_PANEL="$PANEL" SECRET_KEY="$SECRETO" DATABASE_URL="$(url_de "$base_api")" ALMACEN_LOCAL_RUTA="$TMP/datos" "$@"
}
predespliegue() { # predespliegue <árbol> <base>: como en Railway, con ENTORNO=staging y variables de mentira
  (cd "$1" && env -u PGHOST -u PGPORT "${VACIAS[@]}" PYTHONPATH="$1" ENTORNO=staging DOMINIO=prueba.example \
    DOMINIO_PANEL=panel.prueba.example SECRET_KEY="$SECRETO" SECRETO_DEL_BORDE="$BORDE" DATABASE_URL="$(url_de "$2")" R2_ENDPOINT=https://invalido.example \
    R2_ACCESS_KEY_ID=x R2_SECRET_ACCESS_KEY=x R2_BUCKET_PUBLICO=x R2_BUCKET_PRIVADO=x R2_URL_PUBLICA=https://invalido.example \
    "$PYTHON" scripts/predespliegue.py) >"$TMP/predespliegue" 2>&1 || { cat "$TMP/predespliegue"; fallar "predespliegue.py salió con error sobre $2"; }
}
PUERTO="$("$PYTHON" -c 'import socket; s = socket.socket(); s.bind(("127.0.0.1", 0)); print(s.getsockname()[1])')"
# La API sabe por el `Host` si le habla la carta o el panel (ADR-023): se le llama por `localhost`, y
# `dia_perdido.py` pone el del panel en lo del dueño.
API="http://localhost:$PUERTO"
PANEL="panel.localhost"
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
dia() { "$PYTHON" scripts/dia_perdido.py "$1" --api "$API" --panel "$PANEL" --estado "$TMP/estado.json" || fallar "el momento «$1» no salió como dice la guía"; }
revision() { psq -d "$1" -c 'SELECT version_num FROM alembic_version'; }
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
retratar "$VIVA" ayer

echo "   hoy: despliegue con migración ($V_AYER → $V_DESTINO) y un día de trabajo"
predespliegue "$RAIZ" "$VIVA"
[ "$(revision "$VIVA")" = "$V_DESTINO" ] || fallar "la base viva no llegó a $V_DESTINO"
encender_api "$RAIZ" "$VIVA"
dia despues
# Por SQL: con los textos sin publicar la API no deja aceptar.
[ "$(psq -d "$VIVA" -c "WITH a AS (INSERT INTO aceptacion_terminos (restaurante_id, usuario_id, version, huella) SELECT o.restaurante_id, o.usuario_id, v, repeat('a', 64) FROM operador_restaurante o JOIN restaurante r ON r.id = o.restaurante_id, generate_series(1, 2) v WHERE r.slug = 'la-ceiba' AND o.rol = 'propietario' RETURNING 1) SELECT count(*) FROM a")" = 2 ] || fallar "no se guardó quién aceptó los términos"

echo "   desastre: se apaga la API y se restaura al lado, en $NUEVA"
apagar_api
retratar "$VIVA" viva
scripts/restaurar.sh --llave "$TMP/llave.txt" --archivo "$TMP/ayer.dump.age" --base "$NUEVA" --crear >"$TMP/salida_vuelta"
grep -q "la cabeza es $V_DESTINO" "$TMP/salida_vuelta" || fallar "restaurar.sh no avisa que falta migrar"
grep -q 'sigue en su 8.6, paso 7' "$TMP/salida_vuelta" || fallar "restaurar.sh no dice cómo seguir"
es_igual "$NUEVA" ayer # antes de `predespliegue.py`, que la migra
echo "   ok: la base nueva es la de la hora del respaldo, fila por fila y objeto por objeto"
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
for espera in 'LLAMA PRIMERO: personas .*| *3$' 'LLAMA PRIMERO: aparatos .*| *1$' 'restaurante nuevo: .*| *1$' \
  'QR regenerados: .*| *1$' 'platillos nuevos o cambiados: .*| *1$' 'personas dadas de alta: .*| *1$' \
  'aparatos autorizados: .*| *1$' 'mesas que ya se habían cerrado .*| *2$' 'comandas que ya no están *| *2$' 'pagos validados .*| *1$' \
  'aceptaciones de los términos: .*| *2$'; do
  grep -q "$espera" "$TMP/perdido" || fallar "que_se_perdio.sql no trae: $espera"
done

[ "$(grep -c ' | ' "$TMP/perdido")" = 12 ] || fallar "que_se_perdio.sql trae renglones que nadie provocó"
case "$(sed -n 3p "$TMP/perdido")" in *'LLAMA PRIMERO'*) ;; *) fallar "lo urgente no sale arriba" ;; esac
# Lo que se guarda antes de borrar la base de antes (docs/plan/05_Operacion.md §12): está en ella y no en la nueva.
psql --no-psqlrc -X -At -d "$VIVA" -v ON_ERROR_STOP=1 -f deploy/recuperacion/aceptaciones.sql >"$TMP/aceptaciones"
[ "$(cut -d' ' -f1-5 "$TMP/aceptaciones")" = "$(printf '1 de 2 | la-ceiba\n2 de 2 | la-ceiba')" ] || { cat "$TMP/aceptaciones"; fallar "aceptaciones.sql no trae las dos que hay"; }
[ -z "$(psql --no-psqlrc -X -At -d "$NUEVA" -v ON_ERROR_STOP=1 -f deploy/recuperacion/aceptaciones.sql)" ] || fallar "la base nueva ya trae las aceptaciones: este caso no prueba nada"
echo "   ok: quién aceptó los términos sólo está en la base de antes, y aceptaciones.sql lo trae completo"
# La producción de v0.2.0 llega a la migración 0004, sin aparatos ni aceptaciones: la lista no puede fallar entera.
VIEJA="carta_viva_0004_${SUFIJO}"
psq -d postgres -c "CREATE DATABASE \"$VIEJA\" TEMPLATE template0" >/dev/null
(ejecutar "$RAIZ" "$VIEJA" "$PYTHON" -m alembic upgrade 0004_ciclo_de_la_mesa) >"$TMP/alembic" 2>&1 || { cat "$TMP/alembic"; fallar "la base en la 0004"; }
[ -z "$(psq -d "$VIEJA" -c "SELECT to_regclass('aparato_personal')")" ] || fallar "la 0004 ya trae los aparatos: este caso no prueba nada"
psq -d "$VIEJA" >/dev/null <<'SQL'
INSERT INTO restaurante (nombre, slug, creado_en) VALUES ('La de antes', 'la-de-antes', '2026-01-01');
INSERT INTO personal_restaurante (restaurante_id, nombre, pin_hash, creado_en, sesiones_desde) SELECT id, 'Alguien', '$argon2id$prueba', '2026-01-01', '2026-06-01' FROM restaurante;
SQL
psql --no-psqlrc -X -At -d "$VIEJA" -v ON_ERROR_STOP=1 -v corte=2026-03-01T04:00:15Z -f deploy/recuperacion/que_se_perdio.sql >"$TMP/perdido_0004" || fallar "que_se_perdio.sql falla en la 0004"
[ "$(cut -d'|' -f1,3 "$TMP/perdido_0004")" = "La de antes|1" ] || { cat "$TMP/perdido_0004"; fallar "que_se_perdio.sql no da lo que hay en la 0004"; }
psql --no-psqlrc -X -At -d "$VIEJA" -v ON_ERROR_STOP=1 -v restaurante=la-de-antes -f deploy/recuperacion/carta_de_antes.sql >/dev/null || fallar "carta_de_antes.sql falla en la 0004"
echo "   ok: las dos lecturas también corren sobre una base de la 0004 (la de v0.2.0)"

# Sobre la copia recién restaurada y ya usada: el precio es el de antes (deploy/README.md §8.4).
psql --no-psqlrc -X -At -d "$NUEVA" -v ON_ERROR_STOP=1 -v restaurante=la-ceiba -f deploy/recuperacion/carta_de_antes.sql >"$TMP/carta"
PLATILLOS="$(psq -d "$NUEVA" -c "SELECT count(*) FROM platillo p JOIN restaurante r ON r.id = p.restaurante_id WHERE r.slug = 'la-ceiba'")"
[ "$PLATILLOS" -gt 0 ] && [ "$(wc -l <"$TMP/carta")" -eq "$PLATILLOS" ] || fallar "carta_de_antes.sql no trae los $PLATILLOS platillos de La Ceiba"
[ -z "$(psql --no-psqlrc -X -At -d "$NUEVA" -v restaurante=otro -f deploy/recuperacion/carta_de_antes.sql)" ] || fallar "carta_de_antes.sql trae platillos de otro restaurante"
echo "   ok: carta_de_antes.sql enseña los $PLATILLOS platillos de La Ceiba y de nadie más"
# Una categoría dada de baja no toca sus platillos, y el menú deja de enseñarlos: la lectura tiene que decirlo.
grep -q 'categoría dada de baja' "$TMP/carta" && fallar "la semilla ya trae una categoría de baja: este caso no prueba nada"
OCULTOS="$(psq -d "$NUEVA" -c "WITH baja AS (UPDATE categoria_menu SET activa = false WHERE id = (SELECT p.categoria_id FROM platillo p JOIN restaurante r ON r.id = p.restaurante_id WHERE r.slug = 'la-ceiba' AND p.activo ORDER BY p.nombre LIMIT 1) RETURNING id) SELECT count(*) FROM platillo p JOIN baja b ON b.id = p.categoria_id WHERE p.activo")"
psql --no-psqlrc -X -At -d "$NUEVA" -v ON_ERROR_STOP=1 -v restaurante=la-ceiba -f deploy/recuperacion/carta_de_antes.sql >"$TMP/carta"
[ "$OCULTOS" -gt 0 ] && [ "$(grep -c 'categoría dada de baja' "$TMP/carta")" -eq "$OCULTOS" ] || fallar "carta_de_antes.sql no marca los $OCULTOS platillos de una categoría dada de baja"
echo "   ok: y dice cuáles no salían en el menú por su categoría"

echo "   un respaldo más nuevo que la imagen que corre (se había vuelto atrás la versión)"
# La copia del paso 3 está en la cabeza; el código es el de ayer, que no la conoce.
predespliegue "$TMP/ayer" "$DESTINO"
grep -q 'la base va por delante del código' "$TMP/predespliegue" || fallar "predespliegue.py de ayer no avisó que la base va por delante"
[ "$(revision "$DESTINO")" = "$V_DESTINO" ] || fallar "el código de ayer tocó la revisión de la base"
encender_api "$TMP/ayer" "$DESTINO"
menu_responde || fallar "el código de ayer no sirve el menú sobre la base más nueva"
apagar_api
echo "   ok: arranca con aviso, sin migrar, y el menú responde"

# La de antes no se tocó: mismas filas, mismo contenido (con su revisión de Alembic), mismo catálogo.
es_igual "$VIVA" viva
echo "   ok: la base de antes, $VIVA, quedó igual en sus $(wc -l <"$TMP/huella_viva" | tr -d ' ') tablas (huella de cada fila y catálogo)"
echo "   se quedan $(psq -d postgres -c "SELECT count(*) FROM pg_database WHERE right(datname, length('_$SUFIJO')) = '_$SUFIJO'") bases de esta corrida en el PostgreSQL local, todas con «_$SUFIJO» al final (el hook no deja borrarlas)"

awk -v t0="$T0" -v t1="$T1" -v t2="$T2" -v t3="$T3" -v tam="$TAMANO" -v tablas="$TABLAS" -v filas="$FILAS" -v v="$V_DESTINO" -v py="$PYTEST" 'BEGIN {
  printf "RESUMEN: archivo cifrado %d bytes · volcado y cifrado %.1f s · restauración %.1f s · %d tablas, %d filas · alembic %s · pytest: %s · vuelta a producción: bien\n", tam, t1 - t0, t3 - t2, tablas, filas, v, py }'
