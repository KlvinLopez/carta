#!/bin/sh
# Restaura un respaldo de Carta (05_Operacion §4, T-4.3) en una base TEMPORAL.
#
#   scripts/restaurar.sh --llave llave.txt --base carta_restauracion_20261219 \
#       (--archivo ruta/2026-12-19T040015Z.dump.age | --entorno staging --fecha 2026-12-19|ultimo) \
#       [--crear] [--sin-datos] [--pg-restore /ruta/a/pg_restore]
#   scripts/restaurar.sh <fecha|ultimo> --entorno staging ...      (atajo: la fecha como primer argumento)
#   La fecha trae el ÚLTIMO archivo de ese día (UTC); con la hora, 2026-12-19T04, el PRIMERO de esa
#   hora, el de en punto: uno hecho a mano más tarde ya puede traer el daño.
#
# Qué hace, en este orden, y se detiene en el primer paso que falle (nada se restaura a medias:
# `pg_restore --single-transaction`; la única excepción es un archivo cuyo final `age` no verifica, y lo dice):
#   1. Valida argumentos y herramientas. La base de destino debe llevar `temporal`, `restauracion`,
#      `restaura` o `test` como segmento de su nombre (`carta_restauracion_20261219`).
#   2. Si hace falta, baja el archivo de R2 con rclone (variables R2_*; un token de SÓLO LECTURA basta).
#   3. Comprueba que la llave privada abre el archivo y que lo que sale es un volcado de PostgreSQL
#      (`PGDMP`), antes de tocar ninguna base.
#   4. Se niega si la base ya tiene tablas (en cualquier esquema de usuario) o si otra conexión sigue
#      abierta en ella: una restauración cuya red se cortó deja su sesión viva en el servidor, y la
#      siguiente se quedaría esperándola sin decir nada. Con --crear la crea si no existe; sin --crear,
#      debe existir.
#   5. Descifra POR TUBERÍA (mkfifo): el volcado en claro nunca se escribe en disco; sólo el archivo
#      cifrado (que ya es lo que hay en R2) pasa por un directorio temporal. Lo lee `pg_restore`.
#   6. Sin --sin-datos, exige que la copia traiga al menos un restaurante: el respaldo de una base que ya
#      se había vaciado se restaura sin un solo error.
#   7. Dice qué versión de Alembic trae la base y si esta copia del repositorio la conoce, y cuenta las
#      filas de cada tabla (DF-27: las pruebas de integración comprueban el esquema, no los datos;
#      los conteos son lo que dice si el respaldo trae lo que tenía la base). Y nombra cada restaurante
#      por el final de su enlace, con sus platillos, mesas y personas de alta, cuántas comandas trae y
#      la hora de la última en UTC (la del daño tiene que ser posterior).
#
# --sin-datos: restaura sólo el esquema del respaldo y la fila de `alembic_version`, sin ninguna otra
# fila. Las pruebas de integración suponen una base vacía (varias leen tablas enteras: sobre una copia
# con datos reales fallan por eso, no porque el respaldo esté mal; medido en docs/plan/perf/
# restauraciones.md), así que se corren sobre esta copia: prueban que el ESQUEMA que trae el respaldo
# es el que espera el código. Que los datos volvieron lo dicen los conteos de la restauración completa.
#
# Conexión a la base de destino: variables estándar de libpq (PGHOST, PGPORT, PGUSER, PGPASSWORD,
# PGSSLMODE…); la contraseña nunca viaja por la línea de comandos (sería visible en /proc). Sin ellas,
# el socket local con el usuario del sistema. En una base que no está en esta máquina (la de Railway, por
# su dirección pública), PGSSLMODE=require: sin él, libpq acepta seguir sin cifrar (deploy/README.md §8.6).
#
# PostgreSQL: un `pg_restore` más viejo que el `pg_dump` que hizo el volcado NO lo lee. Los respaldos de
# staging y producción son de PostgreSQL 18 (la base de Railway): la restauración real se hace con el
# `pg_restore` de la imagen de `deploy/respaldo/` (`docker run … carta-respaldo`; véase
# deploy/README.md §«Restaurar un respaldo») o con uno de la versión 18 en el PATH, o con --pg-restore.
#
# Secretos: no imprime la llave ni su contenido, y no repite lo que venga en PGHOST, PGPORT o
# PGPASSWORD: quien pega ahí la dirección completa pega también la contraseña. De los errores de
# PostgreSQL enseña el objeto que falló, nunca el contenido de una fila.
#
# Salidas: 0 todo bien; 2 argumentos o entorno mal; 3 la base de destino no es temporal, ya tiene tablas
# u otra conexión la usa; 4 el archivo no se pudo bajar o no se pudo descifrar; 5 la restauración falló;
# 6 se restauró, pero la copia no trae ningún restaurante; 130 y 143, la interrumpieron.
# Finales de línea de Windows: con CRLF `set -eu` ya fallaría de forma incomprensible. Esta línea (que
# termina en un comentario, para que el \r caiga dentro de él) es lo primero que se ejecuta y lo detecta.
case "$(head -n 1 "$0" 2>/dev/null)" in *"$(printf '\r')"*) printf '%s\n' "restaurar: este guion tiene finales de línea de Windows (CRLF) y no puede correr; clona el repositorio con core.autocrlf=false (deploy/README.md §7)" >&2; exit 2 ;; esac # CRLF
set -eu

fallo() {
  echo "restaurar: $1" >&2
  exit "${2:-1}"
}

uso() {
  sed -n '2,12p' "$0" | sed 's/^# \{0,1\}//' >&2
  exit 2
}

llave=""
base=""
archivo=""
entorno=""
fecha=""
crear=0
sin_datos=0
PG_RESTORE="pg_restore"

# La fecha puede ir como primer argumento (la forma que usa 04 §8: `scripts/restaurar.sh <fecha>`).
if [ "$#" -gt 0 ]; then
  case "$1" in
    -*) ;;
    *) fecha="$1"; shift ;;
  esac
fi
while [ "$#" -gt 0 ]; do
  case "$1" in
    --llave) [ "$#" -ge 2 ] || uso; llave="$2"; shift 2 ;;
    --base) [ "$#" -ge 2 ] || uso; base="$2"; shift 2 ;;
    --archivo) [ "$#" -ge 2 ] || uso; archivo="$2"; shift 2 ;;
    --entorno) [ "$#" -ge 2 ] || uso; entorno="$2"; shift 2 ;;
    --fecha) [ "$#" -ge 2 ] || uso; fecha="$2"; shift 2 ;;
    --pg-restore) [ "$#" -ge 2 ] || uso; PG_RESTORE="$2"; shift 2 ;;
    --crear) crear=1; shift ;;
    --sin-datos) sin_datos=1; shift ;;
    -h | --help) uso ;;
    *) fallo "argumento desconocido: $1" 2 ;;
  esac
done

# --- 1. Argumentos y herramientas. -------------------------------------------------------
[ -n "$llave" ] || fallo "falta --llave (ruta de la llave PRIVADA de age)" 2
[ -f "$llave" ] && [ -r "$llave" ] || fallo "la llave no existe o no se puede leer: $llave" 2
grep -q '^AGE-SECRET-KEY-' "$llave" || fallo "el archivo de --llave no trae una llave privada de age (AGE-SECRET-KEY-…)" 2
[ -n "$base" ] || fallo "falta --base (nombre de la base temporal de destino)" 2
case "$base" in
  *[!A-Za-z0-9_]* | '') fallo "el nombre de la base sólo admite letras, dígitos y _" 2 ;;
esac
# `temporal`, `restaura`, `restauracion` o `test` como segmento del nombre; nunca `railway`, `postgres`…
if ! printf '%s' "$base" | grep -Eq '(^|_)(temporal|restaura|restauracion|test)(_|$)'; then
  fallo "'$base' no parece una base temporal: su nombre debe llevar temporal, restaura, restauracion o test como segmento (p. ej. carta_restauracion_20261219)" 3
fi
if [ -n "$archivo" ]; then
  [ -z "$entorno$fecha" ] || fallo "--archivo no se combina con --entorno ni --fecha" 2
  [ -f "$archivo" ] && [ -r "$archivo" ] || fallo "el archivo no existe o no se puede leer: $archivo" 2
else
  [ -n "$entorno" ] && [ -n "$fecha" ] || fallo "dime qué restaurar: --archivo, o --entorno y la fecha (AAAA-MM-DD o ultimo)" 2
  case "$entorno" in
    staging | produccion) ;;
    *) fallo "--entorno debe ser staging o produccion, no '$entorno'" 2 ;;
  esac
  case "$fecha" in
    ultimo) ;;
    [0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]) ;;
    [0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]) ;;
    *) fallo "la fecha debe ser AAAA-MM-DD o ultimo (o AAAA-MM-DDTHH, con la hora UTC), no '$fecha'" 2 ;;
  esac
  for variable in R2_ENDPOINT R2_ACCESS_KEY_ID R2_SECRET_ACCESS_KEY R2_BUCKET_PRIVADO; do
    eval "valor=\${$variable:-}"
    [ -n "$valor" ] || fallo "para bajar de R2 falta la variable $variable (un token de sólo lectura basta)" 2
  done
  command -v rclone >/dev/null 2>&1 || fallo "falta rclone" 2
  # Un archivo de variables escrito en Windows trae \r al final de cada valor.
  R2_ENDPOINT="$(printf '%s' "$R2_ENDPOINT" | tr -d '\r')"
  R2_ACCESS_KEY_ID="$(printf '%s' "$R2_ACCESS_KEY_ID" | tr -d '\r')"
  R2_SECRET_ACCESS_KEY="$(printf '%s' "$R2_SECRET_ACCESS_KEY" | tr -d '\r')"
  R2_BUCKET_PRIVADO="$(printf '%s' "$R2_BUCKET_PRIVADO" | tr -d '\r')"
fi
# Lo mismo con las variables de conexión, si vienen de un archivo escrito en Windows.
for variable in PGHOST PGPORT PGUSER PGPASSWORD PGSSLMODE; do
  eval "valor=\${$variable-}"
  [ -z "$valor" ] || { valor="$(printf '%s' "$valor" | tr -d '\r')"; export "$variable=$valor"; }
done
# Un host y un puerto, y nada más. Se revisan ANTES de conectar porque el error de psql los repite, y el
# rechazo no dice qué venía: puede ser la dirección completa, con su contraseña.
case "${PGHOST-}" in
  *[!A-Za-z0-9._/-]*) fallo "PGHOST no es el nombre de un servidor: escribe sólo lo de antes de los dos puntos, sin usuario, contraseña ni postgresql://" 2 ;;
esac
case "${PGPORT-}" in
  *[!0-9]* | ??????*) fallo "PGPORT no es un puerto: escribe sólo el número de después de los dos puntos" 2 ;;
esac
for herramienta in age psql mkfifo head; do
  command -v "$herramienta" >/dev/null 2>&1 || fallo "falta $herramienta" 2
done
command -v "$PG_RESTORE" >/dev/null 2>&1 || [ -x "$PG_RESTORE" ] || fallo "no encuentro pg_restore ($PG_RESTORE)" 2

TMP="$(mktemp -d)"
PID_AGE=""
PID_RESTORE=""
limpiar() {
  for pid in $PID_RESTORE $PID_AGE; do kill "$pid" 2>/dev/null || true; done
  rm -rf "$TMP"
}
trap limpiar EXIT
# Con Control+C o un `docker stop`, limpiar Y salir: sin el `exit` el guion seguiría con lo que quedara.
trap 'exit 130' INT
trap 'exit 143' TERM
INICIO="$(date +%s)"

# Lo que se enseña de un error de PostgreSQL: las líneas que nombran el objeto. `DETAIL` y `CONTEXT` traen
# la fila que falló, y un «invalid input syntax» trae el valor tras los segundos dos puntos.
sin_filas() {
  grep -E '^(pg_restore|psql): ' "$1" | sed -e 's/\(ERROR:[^:]*:\).*/\1 …/' ${PGHOST:+-e "s|$PGHOST|(PGHOST)|g"} | head -n "$2" >&2 || true
}

# --- 2. Bajar de R2 (sólo el archivo CIFRADO toca el disco). ------------------------------------
if [ -z "$archivo" ]; then
  export RCLONE_CONFIG_R2_TYPE=s3
  export RCLONE_CONFIG_R2_PROVIDER=Cloudflare
  export RCLONE_CONFIG_R2_ENDPOINT="$R2_ENDPOINT"
  export RCLONE_CONFIG_R2_ACCESS_KEY_ID="$R2_ACCESS_KEY_ID"
  export RCLONE_CONFIG_R2_SECRET_ACCESS_KEY="$R2_SECRET_ACCESS_KEY"
  export RCLONE_CONFIG_R2_ACL=private
  export RCLONE_CONFIG_R2_NO_CHECK_BUCKET=true
  origen="r2:${R2_BUCKET_PRIVADO}/respaldos/${entorno}"
  # `--log-level ERROR`: sin el aviso de rclone.conf ausente. Los nombres son <fecha>T<hora>Z.dump.age.
  # Sólo cuentan los que tienen exactamente esa forma, la misma que usa la poda (respaldar.sh).
  if ! rclone lsf --log-level ERROR "$origen" >"$TMP/lista" 2>"$TMP/error"; then
    fallo "no pude listar $origen (credenciales, endpoint o bucket)" 4
  fi
  grep -E '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{6}Z\.dump\.age$' "$TMP/lista" | sort >"$TMP/respaldos" || true
  case "$fecha" in
    ultimo) elegido="$(tail -n 1 "$TMP/respaldos")" ;;
    *T*) elegido="$(grep "^${fecha}" "$TMP/respaldos" | head -n 1 || true)" ;;
    *) elegido="$(grep "^${fecha}" "$TMP/respaldos" | tail -n 1 || true)" ;;
  esac
  [ -n "$elegido" ] || fallo "no hay respaldo de '$fecha' en $origen" 4
  echo "restaurar: bajando $elegido de $origen"
  rclone copyto --log-level ERROR --retries 3 "$origen/$elegido" "$TMP/descargado.dump.age" || fallo "no pude bajar $elegido" 4
  archivo="$TMP/descargado.dump.age"
fi
[ -s "$archivo" ] || fallo "el archivo está vacío" 4
TAMANO="$(wc -c <"$archivo" | tr -d ' ')"

# --- 3. ¿La llave abre el archivo y lo que sale es un volcado de PostgreSQL? ---------------------
# Sólo se leen 5 bytes ("PGDMP" abre todo volcado -Fc); age muere por SIGPIPE y eso no es un error.
CABECERA="$(age --decrypt --identity "$llave" "$archivo" 2>/dev/null | head -c 5 || true)"
[ "$CABECERA" = "PGDMP" ] || fallo "la llave no abre el archivo, o lo que trae no es un volcado de pg_dump -Fc" 4

# --- 4. La base de destino: existe (o se crea) y está vacía. ---------------------------------------
# Primero, que el servidor conteste: con una dirección o una contraseña mal copiadas, «no pude crear la
# base» mandaría a buscar el problema donde no está.
if ! psql --no-psqlrc --no-password -X -At -d postgres -c "SELECT 1" >/dev/null 2>"$TMP/error"; then
  sin_filas "$TMP/error" 5
  fallo "no pude conectarme al servidor de PostgreSQL (PGHOST, PGPORT, PGUSER o PGPASSWORD); no se tocó nada" 5
fi
existe="$(psql --no-psqlrc --no-password -X -At -d postgres -c "SELECT 1 FROM pg_database WHERE datname = '$base'" 2>/dev/null || true)"
if [ "$existe" != "1" ]; then
  if [ "$crear" = 1 ]; then
    psql --no-psqlrc --no-password -X -q -d postgres -v ON_ERROR_STOP=1 -c "CREATE DATABASE \"$base\" TEMPLATE template0" >/dev/null \
      || fallo "no pude crear la base $base" 5
    echo "restaurar: base $base creada"
  else
    fallo "la base $base no existe (créala vacía, o usa --crear)" 3
  fi
fi
# Antes que las tablas: lo que una restauración cortada creó no se ve mientras su sesión siga abierta.
otras="$(psql --no-psqlrc --no-password -X -At -v ON_ERROR_STOP=1 -d postgres -c "SELECT count(*) FROM pg_stat_activity WHERE datname = '$base' AND coalesce(backend_type, 'client backend') = 'client backend'" 2>/dev/null)" \
  || fallo "no pude ver quién más usa la base $base" 5
[ "$otras" = "0" ] || fallo "otra conexión sigue abierta en la base $base (¿una restauración que se cortó?): repite con otro nombre de base" 3
export PGDATABASE="$base"
tablas="$(psql --no-psqlrc --no-password -X -At -v ON_ERROR_STOP=1 -c "SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE c.relkind IN ('r','p','v','m','S','f') AND n.nspname NOT IN ('pg_catalog','information_schema','pg_toast') AND n.nspname NOT LIKE 'pg_temp%' AND n.nspname NOT LIKE 'pg_toast_temp%'" 2>/dev/null)" \
  || fallo "no pude conectarme a la base $base" 5
[ "$tablas" = "0" ] || fallo "la base $base ya tiene objetos ($tablas): restaura sobre una base vacía y nueva" 3

# --- 5. Descifrar por tubería y restaurar. -------------------------------------------------------
# Una pasada = un descifrado y un `pg_restore` en una sola transacción. Con --sin-datos son dos
# (esquema; y sólo la fila de alembic_version), cada una con su propio descifrado.
pasada() {
  rm -f "$TMP/volcado"
  mkfifo "$TMP/volcado"
  age --decrypt --identity "$llave" "$archivo" >"$TMP/volcado" 2>"$TMP/error_age" &
  PID_AGE=$!
  set +e
  # En segundo plano y con `wait`: mientras una orden corre en primer plano, sh no atiende las señales, y
  # dentro de un contenedor Control+C sólo le llega a él.
  "$PG_RESTORE" --no-password --no-owner --no-privileges --exit-on-error --single-transaction \
    "$@" --dbname="$base" <"$TMP/volcado" 2>"$TMP/error_restore" &
  PID_RESTORE=$!
  wait "$PID_RESTORE"
  codigo_restore=$?
  PID_RESTORE=""
  if [ "$codigo_restore" -ne 0 ]; then
    kill "$PID_AGE" 2>/dev/null
  fi
  wait "$PID_AGE"
  codigo_age=$?
  PID_AGE=""
  set -e
  if [ "$codigo_restore" -ne 0 ] || [ "$codigo_age" -ne 0 ]; then
    echo "restaurar: pg_restore salió con $codigo_restore y age con $codigo_age; su mensaje (sin datos del volcado):" >&2
    sin_filas "$TMP/error_restore" 15
    head -n 5 "$TMP/error_age" >&2 || true
    if [ "$codigo_restore" -ne 0 ]; then
      fallo "la restauración falló; la base $base quedó sin cambios (una sola transacción)" 5
    fi
    # age verifica el final del archivo DESPUÉS de entregar los datos: un archivo truncado justo en un
    # límite de bloque puede dejar a pg_restore con un volcado completo y confirmado.
    fallo "age no pudo verificar el archivo completo: la base $base NO es confiable: repite con otro nombre de base" 5
  fi
}
if [ "$sin_datos" = 1 ]; then
  pasada --schema-only
  pasada --data-only --table=alembic_version
else
  pasada
fi
FIN="$(date +%s)"

consulta() {
  psql --no-psqlrc --no-password -X -At -v ON_ERROR_STOP=1 -d "$base" -c "$1"
}

# --- 6. ¿Trae algún restaurante? -----------------------------------------------------------------
if [ "$sin_datos" = 0 ]; then
  hay="$(consulta "SELECT count(*) FROM (SELECT 1 FROM restaurante LIMIT 1) r" 2>/dev/null || true)"
  [ "$hay" = "1" ] || fallo "esta copia no trae ningún restaurante: usa una fecha anterior, con otro nombre de base" 6
fi

# --- 7. Qué trae la base. ------------------------------------------------------------------------
version="$(consulta "SELECT version_num FROM alembic_version" 2>/dev/null || true)"
echo "restaurar: listo en $((FIN - INICIO)) s · archivo cifrado de $TAMANO bytes · base $base"
if [ -z "$version" ]; then
  echo "restaurar: la base no trae alembic_version (¿no es una base de Carta?)" >&2
  exit 5
fi
echo "alembic: $version"
raiz="$(cd "$(dirname "$0")/.." && pwd)"
if [ -d "$raiz/migrations/versions" ]; then
  if grep -qs "^revision.*= \"$version\"" "$raiz"/migrations/versions/*.py; then
    # La cabeza es la revisión que ninguna otra nombra como down_revision.
    cabeza=""
    for f in "$raiz"/migrations/versions/*.py; do
      r="$(sed -n 's/^revision[^=]*= "\(.*\)"/\1/p' "$f" | head -n 1)"
      [ -n "$r" ] || continue
      if ! grep -qs "^down_revision.*= \"$r\"" "$raiz"/migrations/versions/*.py; then cabeza="$r"; fi
    done
    if [ "$version" = "$cabeza" ]; then
      echo "alembic: esta copia del repositorio la conoce y es su cabeza"
    else
      echo "alembic: esta copia del repositorio la conoce; la cabeza es $cabeza (alembic upgrade head la sube)"
    fi
  else
    echo "alembic: AVISO: esta copia del repositorio NO conoce la revisión $version; usa una rama de master más nueva" >&2
  fi
fi
echo "filas por tabla (sólo conteos, sin datos):"
consulta "SELECT format('  %s.%s', table_schema, table_name) || ' ' || (xpath('/row/c/text()', query_to_xml(format('SELECT count(*) AS c FROM %I.%I', table_schema, table_name), false, true, '')))[1]::text FROM information_schema.tables WHERE table_type = 'BASE TABLE' AND table_schema NOT IN ('pg_catalog','information_schema') ORDER BY table_schema, table_name"
# Lo que sigue depende de para qué se restauró. Las pruebas VACÍAN tablas y suponen una base sin filas:
# nunca se corren sobre una copia que se va a usar.
if [ "$sin_datos" = 1 ]; then
  echo "restaurar: esta copia no trae filas: es la de las pruebas (deploy/README.md §7, paso 9)"
else
  # `slug` es público: es el final del enlace de su personal. Con él se mira una carta (§8.6, paso 7).
  echo "restaurantes de esta copia (el final de su enlace, lo que tenía de alta y sus comandas, con la hora UTC de la última):"
  # En UTC como el nombre del archivo, y sin `zona_horaria`: una copia de `v0.1.0` no tiene esa columna.
  consulta "SELECT format('  %s: %s platillos, %s mesas, %s personas, %s', r.slug, (SELECT count(*) FROM platillo x WHERE x.restaurante_id = r.id AND x.activo), (SELECT count(*) FROM mesa x WHERE x.restaurante_id = r.id AND x.activa), (SELECT count(*) FROM personal_restaurante x WHERE x.restaurante_id = r.id AND x.activo), (SELECT CASE count(*) WHEN 0 THEN 'sin comandas' ELSE format('%s comandas, la última %s UTC', count(*), to_char(max(c.creada_en) AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI')) END FROM comanda c WHERE c.restaurante_id = r.id)) FROM restaurante r ORDER BY r.slug"
  echo "restaurar: compara los conteos con lo que esperabas. Si vienes de deploy/README.md §8, sigue en su 8.6, paso 7: mirar una carta y cerrar la puerta"
fi
