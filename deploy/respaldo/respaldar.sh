#!/bin/sh
# Respaldo de la base de Carta (05_Operacion §4): pg_dump -Fc → cifrado con age (llave pública)
# → R2 por rclone → poda de los respaldos viejos. Sale con código ≠ 0 si cualquier paso falla.
# Corre cada hora (B24). La poda deja todos los de las últimas 48 horas y, de lo anterior, uno por
# día; ante cualquier duda (lista, reloj) no borra nada.
#
# Variables (todas por entorno; ningún archivo de credenciales):
#   DATABASE_URL         la misma de la API (acepta postgresql+asyncpg://; `?ssl=require` de asyncpg
#                        se traduce a `sslmode=require` de libpq). La contraseña viaja por PGPASSWORD,
#                        nunca en la línea de comandos (sería visible en /proc/<pid>/cmdline).
#   RESPALDO_CLAVE_AGE   llave PÚBLICA de age (age1...); la privada vive fuera del servidor
#   R2_ENDPOINT, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET_PRIVADO
#   ENTORNO              staging | produccion: prefijo en el bucket, respaldos/<ENTORNO>/<fecha>.dump.age
#   RESPALDO_DIAS        entero ≥ 1, días que se conserva el de cada día (30 por defecto; el bucket
#                        tiene además su ciclo de vida).
set -eu
# busybox ash lo soporta; dash no (y aquí no hay tuberías críticas). Se prueba en un subshell:
# un `set` que falla es un error de builtin especial y abortaría el script aunque lleve `|| true`.
if (set -o pipefail) 2>/dev/null; then set -o pipefail; fi

fallo() {
  echo "respaldo: $1" >&2
  exit "${2:-1}"
}

# %XX → carácter, en sh puro (printf de dash no entiende \x; el octal sí es POSIX).
decodificar_porcentaje() {
  resto="$1"
  salida=""
  while :; do
    case "$resto" in
      *%[0-9A-Fa-f][0-9A-Fa-f]*)
        antes="${resto%%\%[0-9A-Fa-f][0-9A-Fa-f]*}"
        hex="${resto#"$antes"%}"
        hex="${hex%"${hex#??}"}"
        resto="${resto#"$antes"%??}"
        # shellcheck disable=SC2059
        salida="$salida$antes$(printf "\\$(printf '%03o' "$((0x$hex))")")"
        ;;
      *)
        salida="$salida$resto"
        break
        ;;
    esac
  done
  printf '%s' "$salida"
}

# --- 0. Variables: todo se valida ANTES de tocar la base. ---------------------------------
for variable in DATABASE_URL RESPALDO_CLAVE_AGE R2_ENDPOINT R2_ACCESS_KEY_ID R2_SECRET_ACCESS_KEY R2_BUCKET_PRIVADO ENTORNO; do
  eval "valor=\${$variable:-}"
  [ -n "$valor" ] || fallo "falta la variable $variable" 2
done
case "$ENTORNO" in
  staging | produccion) ;;
  *) fallo "ENTORNO debe ser staging o produccion, no '$ENTORNO'" 2 ;;
esac
RESPALDO_DIAS="${RESPALDO_DIAS:-30}"
case "$RESPALDO_DIAS" in
  '' | *[!0-9]*) fallo "RESPALDO_DIAS debe ser un entero >= 1, no '$RESPALDO_DIAS'" 2 ;;
esac
[ "$RESPALDO_DIAS" -ge 1 ] || fallo "RESPALDO_DIAS debe ser un entero >= 1, no '$RESPALDO_DIAS'" 2
case "$RESPALDO_CLAVE_AGE" in
  age1*) ;;
  *) fallo "RESPALDO_CLAVE_AGE debe ser la llave PÚBLICA de age (empieza por age1)" 2 ;;
esac

# --- 1. DATABASE_URL → PG* (libpq). Forma: esquema://usuario:clave@host[:puerto]/base[?consulta]
# Se corta en la ÚLTIMA `@`: con una contraseña que la traiga sin codificar, cortar en la primera
# mandaría un trozo de ella como nombre del servidor (y al log).
sin_esquema="${DATABASE_URL#*://}"
case "$sin_esquema" in
  *@*) credenciales="${sin_esquema%@*}"; resto="${sin_esquema##*@}" ;;
  *) credenciales=""; resto="$sin_esquema" ;;
esac
case "$resto" in
  */*) host_puerto="${resto%%/*}"; base_consulta="${resto#*/}" ;;
  *) fallo "DATABASE_URL sin nombre de base" 2 ;;
esac
case "$base_consulta" in
  *\?*) PGDATABASE="${base_consulta%%\?*}"; consulta="${base_consulta#*\?}" ;;
  *) PGDATABASE="$base_consulta"; consulta="" ;;
esac
case "$credenciales" in
  *:*) PGUSER="${credenciales%%:*}"; clave="${credenciales#*:}" ;;
  *) PGUSER="$credenciales"; clave="" ;;
esac
case "$host_puerto" in
  *:*) PGHOST="${host_puerto%%:*}"; PGPORT="${host_puerto#*:}" ;;
  *) PGHOST="$host_puerto"; PGPORT=5432 ;;
esac
[ -n "$PGDATABASE" ] && [ -n "$PGHOST" ] && [ -n "$PGUSER" ] || fallo "DATABASE_URL incompleta (usuario, host o base)" 2
# La contraseña puede venir codificada en la URL (%40 por @): se decodifica para PGPASSWORD.
PGPASSWORD="$(decodificar_porcentaje "$clave")"
PGSSLMODE=""
if [ -n "$consulta" ]; then
  # Sólo se entiende el ssl de asyncpg; cualquier otro parámetro es un error, no se ignora.
  case "$consulta" in
    ssl=require | sslmode=require) PGSSLMODE=require ;;
    ssl=disable | sslmode=disable) PGSSLMODE=disable ;;
    *) fallo "DATABASE_URL con parámetros que no se traducen a libpq: '$consulta'" 2 ;;
  esac
fi
export PGHOST PGPORT PGUSER PGPASSWORD PGDATABASE
[ -n "$PGSSLMODE" ] && export PGSSLMODE

FECHA="$(date -u +%Y-%m-%dT%H%M%SZ)"
ARCHIVO="${FECHA}.dump.age"
DESTINO="r2:${R2_BUCKET_PRIVADO}/respaldos/${ENTORNO}"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT INT TERM

# rclone configurado sólo por variables de entorno (remoto `r2`), sin rclone.conf.
export RCLONE_CONFIG_R2_TYPE=s3
export RCLONE_CONFIG_R2_PROVIDER=Cloudflare
export RCLONE_CONFIG_R2_ENDPOINT="$R2_ENDPOINT"
export RCLONE_CONFIG_R2_ACCESS_KEY_ID="$R2_ACCESS_KEY_ID"
export RCLONE_CONFIG_R2_SECRET_ACCESS_KEY="$R2_SECRET_ACCESS_KEY"
export RCLONE_CONFIG_R2_ACL=private
export RCLONE_CONFIG_R2_NO_CHECK_BUCKET=true

# Con plazo: Railway no arranca una corrida si la anterior sigue viva, así que una colgada dejaría a
# Carta sin respaldos sin que nada se ponga en rojo. 30 y 15 minutos [supuesto].
r2() { timeout 900 rclone "$@"; }

# --- 2. Volcado (sin tubería: el código de salida de pg_dump manda). -----------------------
echo "respaldo: volcando $PGDATABASE@$PGHOST ($ENTORNO)"
timeout 1800 pg_dump --format=custom --no-password --file="$TMP/base.dump"
[ -s "$TMP/base.dump" ] || fallo "el volcado salió vacío"

# --- 3. Cifrado con la llave pública: nadie en el servidor puede leer el resultado. --------
age --recipient "$RESPALDO_CLAVE_AGE" --output "$TMP/$ARCHIVO" "$TMP/base.dump"
rm -f "$TMP/base.dump"
TAMANO="$(wc -c < "$TMP/$ARCHIVO" | tr -d ' ')"
[ "$TAMANO" -gt 0 ] || fallo "el archivo cifrado salió vacío"

# --- 4. Subida y comprobación del tamaño. ----------------------------------------------------
# Directo a su nombre: S3 no deja objetos a medias (un corte no publica nada), así que lo que termina
# en `.dump.age` está entero. Dos corridas en el mismo segundo escriben el mismo nombre y la segunda
# sólo lo reemplaza por otro archivo completo.
echo "respaldo: subiendo $ARCHIVO ($TAMANO bytes) a $DESTINO"
r2 copyto --retries 3 "$TMP/$ARCHIVO" "$DESTINO/$ARCHIVO"
# A un archivo y no por tubería: sin `pipefail` el fallo de `rclone` pasaría por un tamaño distinto.
r2 size --json "$DESTINO/$ARCHIVO" > "$TMP/tamano" ||
  fallo "no pude comprobar el tamaño de $ARCHIVO: se queda como está y no se podó"
REMOTO="$(sed -n -e 's/.*"bytes":[[:space:]]*\([0-9][0-9]*\).*/\1/p' "$TMP/tamano")"
# Una respuesta sin número tampoco dice que el archivo esté mal: no se borra por no entenderla.
[ -n "$REMOTO" ] || fallo "no entendí el tamaño de $ARCHIVO que dijo R2: se queda como está y no se podó"
if [ "$REMOTO" != "$TAMANO" ]; then
  # Lo que llegó no es lo que salió: no puede quedarse con nombre de respaldo. Sólo se quita ése.
  r2 deletefile "$DESTINO/$ARCHIVO" ||
    fallo "el tamaño remoto ($REMOTO) no coincide con el local ($TAMANO) y no pude borrar $ARCHIVO: bórralo a mano en R2"
  fallo "el tamaño remoto ($REMOTO) no coincide con el local ($TAMANO): borré $ARCHIVO y no se podó"
fi

# --- 5. Poda (B24). ------------------------------------------------------------------------
# Se quedan: todos los de las últimas 48 horas; de lo anterior, uno por día (el de las 04 UTC o, si
# falta, el primero de ese día) durante RESPALDO_DIAS; y siempre el recién subido y el último de
# antes (mientras no pase de RESPALDO_DIAS, el plazo que promete el aviso de privacidad).
# Las edades salen de la hora con la que R2 recibió cada archivo, no del reloj de este contenedor.
# Un nombre que no es de un respaldo no se toca. Uno vacío, o cuyo nombre dice una hora a más de 60
# minutos de la de su llegada, no cuenta como el de ningún día y sólo sale al pasar RESPALDO_DIAS.
echo "respaldo: podando en $DESTINO (todo lo de 48 horas y uno por día durante $RESPALDO_DIAS días)"
# En segundos desde 1970: sin eso `lsf` escribe la hora en la zona del contenedor.
r2 lsf --files-only --use-server-modtime --format tsp --separator ';' --time-format unix "$DESTINO" > "$TMP/lista" ||
  fallo "no pude listar $DESTINO: no se borró nada"

codigo=0
awk -v nuevo="$ARCHIVO" -v tamano="$TAMANO" -v dias="$RESPALDO_DIAS" '
  # La fecha del nombre («AAAA-MM-DD…») y su hora → segundos desde 1970, en UTC.
  function segundos(f, h, m, s,   a, mes, ya, dias) {
    a = substr(f, 1, 4) + 0
    mes = substr(f, 6, 2) + 0
    if (mes <= 2) { a -= 1; mes += 12 }
    ya = a % 400
    dias = int(a / 400) * 146097 + ya * 365 + int(ya / 4) - int(ya / 100)
    dias += int((153 * (mes - 3) + 2) / 5) + substr(f, 9, 2) - 1 - 719468
    return dias * 86400 + h * 3600 + m * 60 + s
  }
  # Cada línea: «segundos;bytes;nombre». El nombre es todo lo que sigue.
  {
    p = index($0, ";")
    if (!p) next
    llego = substr($0, 1, p - 1)
    if (llego !~ /^[0-9]+$/) next
    resto = substr($0, p + 1)
    q = index(resto, ";")
    if (!q) next
    nombre = substr(resto, q + 1)
    if (nombre !~ /^[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9][0-9][0-9][0-9][0-9]Z\.dump\.age$/) next
    n++
    N[n] = nombre
    B[n] = substr(resto, 1, q - 1) + 0
    R[n] = llego + 0
    difiere = R[n] - segundos(nombre, substr(nombre, 12, 2), substr(nombre, 14, 2), substr(nombre, 16, 2))
    CUADRA[n] = (difiere <= 3600 && difiere >= -3600)
    if (nombre == nuevo) yo = n
  }
  END {
    if (!yo || B[yo] != tamano + 0) exit 3
    if (!CUADRA[yo]) exit 4
    for (i = 1; i <= n; i++) {
      if (!CUADRA[i]) raros++
      if (!CUADRA[i] || !B[i]) continue
      BUENO[i] = 1
      dia = substr(N[i], 1, 10)
      cuatro = (substr(N[i], 12, 2) == "04")
      j = DEL_DIA[dia]
      if (!j || cuatro > ES4[dia] || (cuatro == ES4[dia] && R[i] < R[j])) { DEL_DIA[dia] = i; ES4[dia] = cuatro }
      if (i != yo && (!previo || R[i] > R[previo])) previo = i
    }
    for (i = 1; i <= n; i++) {
      edad = R[yo] - R[i]
      if (i == yo || edad <= 172800) continue
      if (edad <= dias * 86400 && (!BUENO[i] || i == previo || DEL_DIA[substr(N[i], 1, 10)] == i)) continue
      print "borrar " N[i]
    }
    if (raros) print "raros " raros
  }
' "$TMP/lista" > "$TMP/poda" || codigo=$?
case "$codigo" in
  0) ;;
  3) fallo "la lista de $DESTINO no trae el respaldo recién subido: no se borró nada" ;;
  4) fallo "el reloj de este contenedor va mal: el nombre $ARCHIVO no cuadra con la hora en que R2 lo recibió. No se borró nada" ;;
  *) fallo "no pude decidir qué borrar: no se borró nada" ;;
esac

RAROS="$(sed -n 's/^raros //p' "$TMP/poda")"
[ -z "$RAROS" ] ||
  echo "respaldo: aviso: $RAROS archivo(s) con un nombre que no cuadra con su hora de llegada"
fallidos=""
for nombre in $(sed -n 's/^borrar //p' "$TMP/poda"); do
  if r2 deletefile "$DESTINO/$nombre"; then
    echo "respaldo: borrado $nombre"
  else
    fallidos="$fallidos $nombre"
  fi
done
if [ -n "$fallidos" ]; then
  # Otra corrida pudo borrarlo antes: sólo es un error si sigue ahí.
  r2 lsf --files-only "$DESTINO" > "$TMP/lista" || fallo "no pude borrar:$fallidos"
  for nombre in $fallidos; do
    ! grep -qxF "$nombre" "$TMP/lista" || fallo "no pude borrar $nombre"
  done
fi

echo "respaldo: listo $DESTINO/$ARCHIVO"
