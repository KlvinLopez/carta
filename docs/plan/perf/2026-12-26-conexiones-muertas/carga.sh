#!/bin/sh
# La carga normal de T-4.4 («sábado», 15 restaurantes), antes y después de T-4.94, y cuánto se acerca cada
# espera a su plazo. Nada más puede estar corriendo en la máquina.
#
#   DATABASE_URL=…/carta_carga_<algo> sh docs/plan/perf/2026-12-26-conexiones-muertas/carga.sh <manifiesto.json> <carpeta temporal>
#
# La base y el manifiesto, como dice el skill /carga. Escribe `salidas/carga.jsonl`.
set -eu
AQUI=$(cd "$(dirname "$0")" && pwd)
RAIZ=$(cd "$AQUI/../../../.." && pwd)
MANIFIESTO=$1
TMP=$2
ANTES=2ff184b
cd "$RAIZ"
export ENTORNO=desarrollo PYTHONPATH="$RAIZ" MARGENES="$TMP/margenes"
mkdir -p "$TMP/antes" "$MARGENES"
git archive "$ANTES" app | tar -x -C "$TMP/antes"
: > "$TMP/carga.jsonl"

# corrida <etiqueta> <carpeta de la app> <módulo> <procesos dando vueltas>
corrida() {
  uv run python scripts/sembrar_carga.py --solo-liberar > /dev/null 2>&1
  psql "$(echo "$DATABASE_URL" | sed 's/+asyncpg//')" -qc 'vacuum analyze' > /dev/null
  rm -f "$MARGENES"/*.json
  log="$TMP/api-$1.log"
  PYTHONPATH="$2" taskset -c 0,1 .venv/bin/uvicorn "$3" --app-dir "$2" --workers 2 --timeout-graceful-shutdown 3 --no-access-log > "$log" 2>&1 &
  api=$!
  vueltas=
  i=0
  while [ "$i" -lt "$4" ]; do
    .venv/bin/python -c 'while True: pass' &
    vueltas="$vueltas $!"
    i=$((i + 1))
  done
  timeout 60 sh -c 'until curl -fsS http://localhost:8000/ready > /dev/null 2>&1; do :; done'
  taskset -c 2 node pruebas/carga/carga.mjs --escenario sabado --manifiesto "$MANIFIESTO" --padre "$api" \
    --restaurantes 15 --ciclo-s 900 --calentar 45 --duracion 240 --etiqueta "$1" > "$TMP/una.json"
  [ -z "$vueltas" ] || kill $vueltas
  kill "$api"
  wait "$api" || true
  .venv/bin/python - "$TMP/una.json" "$log" "$MARGENES" "$4" >> "$TMP/carga.jsonl" <<'PY'
import json, pathlib, sys
una, log, margenes, vueltas = sys.argv[1:]
linea = json.loads(pathlib.Path(una).read_text())
registro = pathlib.Path(log).read_text()
linea["procesos_de_carga"] = int(vueltas)
linea["registro"] = {
    "sueltas": registro.count("se suelta la conexión"),
    "cortadas_por_calladas": registro.count("la base cortó una transacción"),
    "sentencias_cortadas": registro.count("plazo de sentencia vencido"),
    "sin_base": registro.count("sin conexión con la base"),
}
linea["margenes"] = [json.loads(f.read_text()) for f in sorted(pathlib.Path(margenes).glob("*.json"))]
print(json.dumps(linea, ensure_ascii=False))
PY
  echo "$(date -u +%H:%M:%S) $1"
}

corrida antes-1 "$TMP/antes" app.main:app 0
corrida ahora-1 "$RAIZ" app.main:app 0
corrida antes-2 "$TMP/antes" app.main:app 0
corrida ahora-2 "$RAIZ" app.main:app 0
corrida margen "$AQUI" medida:app 0
corrida margen-a-tope "$AQUI" medida:app 8
cp "$TMP/carga.jsonl" "$AQUI/salidas/carga.jsonl"
