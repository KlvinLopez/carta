#!/bin/sh
# Corre `respaldar.sh` DENTRO de la imagen `carta-respaldo`, con su sh, su awk, su date y su age de
# verdad; `pg_dump` y `rclone` son de mentira (una carpeta hace de bucket). Lo demás de la poda lo
# prueban `tests/unit/test_respaldo*.py`, que corren con el sh y el awk del sistema, no con los de la
# imagen. La CI lo corre en el job `imagen`:
#   docker run --rm -v "$PWD/scripts:/pruebas:ro" carta-respaldo:test sh /pruebas/probar_poda_en_imagen.sh
set -eu

guion="${RESPALDAR:-/usr/local/bin/respaldar.sh}"
base="$(mktemp -d)"
trap 'rm -rf "$base"' EXIT
carpeta="$base/bucket/carta-privado/respaldos/staging"
mkdir -p "$base/bin" "$carpeta"

cat >"$base/bin/pg_dump" <<'FALSO'
#!/bin/sh
for a in "$@"; do case "$a" in --file=*) printf 'PGDMP de mentira' >"${a#--file=}" ;; esac; done
FALSO
cat >"$base/bin/rclone" <<'FALSO'
#!/bin/sh
# Las órdenes que usa respaldar.sh. `r2:<cubo>/ruta` es `$BUCKET/<cubo>/ruta`; la fecha de modificación
# hace de hora de llegada a R2.
orden="$1"; shift
rutas=""
while [ "$#" -gt 0 ]; do
  case "$1" in
    --retries | --format | --separator | --time-format) shift 2 ;;
    --*) shift ;;
    *) rutas="$rutas $1"; shift ;;
  esac
done
set -- $rutas
alla() { case "$1" in r2:*) printf '%s' "$BUCKET/${1#r2:}" ;; *) printf '%s' "$1" ;; esac; }
case "$orden" in
  copyto) cp "$(alla "$1")" "$(alla "$2")" ;;
  size) printf '{"count":1,"bytes":%s,"sizeless":0}\n' "$(wc -c <"$(alla "$1")" | tr -d ' ')" ;;
  lsf) for f in "$(alla "$1")"/*; do printf '%s;%s;%s\n' "$(stat -c %Y "$f")" "$(stat -c %s "$f")" "${f##*/}"; done ;;
  deletefile) rm "$(alla "$1")" ;;
  *) echo "rclone de mentira: orden desconocida $orden" >&2; exit 9 ;;
esac
FALSO
chmod +x "$base/bin/pg_dump" "$base/bin/rclone"

ahora="$(date +%s)"
: >"$base/esperado"
# sembrar <segundos de la hora del nombre> <queda|sale>: llega a R2 10 s después de su nombre.
sembrar() {
  archivo="$(date -u -d "@$1" +%Y-%m-%dT%H%M%SZ).dump.age"
  printf 'age-encryption.org/v1\nviejo' >"$carpeta/$archivo"
  touch -d "@$(($1 + 10))" "$carpeta/$archivo"
  [ "$2" = sale ] || echo "$archivo" >>"$base/esperado"
}
# Los segundos de las <hora> UTC de hace <n> días.
hace() { date -u -d "$(date -u -d "@$((ahora - $1 * 86400))" +%Y-%m-%d) $2" +%s; }

# Las tres reglas: de 48 horas, todos; de antes, uno por día (el de las 04 o, si falta, el primero);
# pasados 30 días, ninguno. Y un nombre ajeno no se toca.
sembrar "$((ahora - 3600))" queda
sembrar "$((ahora - 47 * 3600))" queda
# El de las 04 del mismo día: así el de hace 47 horas no es «el del día» y sólo lo salvan las 48 horas.
sembrar "$(date -u -d "$(date -u -d "@$((ahora - 47 * 3600))" +%Y-%m-%d) 04:00:05" +%s)" queda
sembrar "$(hace 5 01:00:05)" sale
sembrar "$(hace 5 04:00:05)" queda
sembrar "$(hace 5 15:00:05)" sale
sembrar "$(hace 6 07:00:05)" queda
sembrar "$(hace 6 12:00:05)" sale
sembrar "$(hace 40 04:00:05)" sale
printf 'ajeno' >"$carpeta/notas.txt"
touch -d "@$((ahora - 40 * 86400))" "$carpeta/notas.txt"
echo notas.txt >>"$base/esperado"

age-keygen -o "$base/llave.txt" 2>/dev/null
publica="$(age-keygen -y "$base/llave.txt")"
salida="$(
  env PATH="$base/bin:$PATH" BUCKET="$base/bucket" ENTORNO=staging R2_BUCKET_PRIVADO=carta-privado \
    DATABASE_URL=postgresql://carta:x@postgres/carta RESPALDO_CLAVE_AGE="$publica" \
    R2_ENDPOINT=https://invalido.example R2_ACCESS_KEY_ID=x R2_SECRET_ACCESS_KEY=x \
    sh "$guion" 2>&1
)" || { printf '%s\n' "$salida"; echo "FALLO: respaldar.sh salió en rojo"; exit 1; }
printf '%s\n' "$salida"

nuevo="$(printf '%s\n' "$salida" | sed -n 's|^respaldo: listo .*/||p')"
[ -n "$nuevo" ] || { echo "FALLO: no dijo qué subió"; exit 1; }
[ "$(age --decrypt --identity "$base/llave.txt" "$carpeta/$nuevo")" = "PGDMP de mentira" ] ||
  { echo "FALLO: lo subido no se abre con la llave"; exit 1; }
echo "$nuevo" >>"$base/esperado"
sort -u "$base/esperado" >"$base/esperado.ordenado"
ls "$carpeta" | sort >"$base/quedan"
diff "$base/esperado.ordenado" "$base/quedan" || { echo "FALLO: no quedó lo que dice la regla (- esperado, + quedó)"; exit 1; }
echo "la poda dentro de la imagen: bien ($(wc -l <"$base/quedan" | tr -d ' ') archivos)"
