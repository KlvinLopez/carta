#!/usr/bin/env bash
# Deja lista una máquina de macOS de GitHub para los teléfonos simulados (T-4.100): PostgreSQL, el build, Appium y el
# iPhone, todo a la vez. Cada parte escribe su registro y dice cuánto tardó; si una falla, enseña su cola.
set -euo pipefail
raiz=$(cd "$(dirname "$0")/../.." && pwd)
salida=${CARTA_SALIDA:?}
mkdir -p "$salida/preparar" "$APPIUM_HOME"

base_de_datos() {
  brew install --quiet postgresql@16
  local bin
  bin="$(brew --prefix postgresql@16)/bin"
  echo "$bin" >> "$GITHUB_PATH"
  "$bin/initdb" -D "$RUNNER_TEMP/pg" -U carta --auth=trust -E UTF8 --locale=C
  "$bin/pg_ctl" -D "$RUNNER_TEMP/pg" -l "$salida/preparar/pg.log" -o "-c listen_addresses=localhost -c fsync=off" -w start
  "$bin/createdb" -h localhost -U carta carta_test
}
producto() {
  cd "$raiz"
  uv sync --locked
  npm --prefix frontend ci --no-audit --no-fund
  npm --prefix frontend run build
}
appium() {
  local en="$RUNNER_TEMP/appium-npm"
  # Playwright sólo para que `comun.mjs` arranque: aquí nadie abre sus navegadores.
  PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 npm install --prefix "$en" --no-save --no-audit --no-fund "appium@$APPIUM_VERSION" playwright@1.63.0
  echo "NODE_PATH=$en/node_modules" >> "$GITHUB_ENV"
  export PATH="$en/node_modules/.bin:$PATH"
  command appium driver install --source=npm "appium-xcuitest-driver@$XCUITEST_VERSION"
  command appium driver run xcuitest download-wda -- --kind=sim --platform=ios --outdir="$RUNNER_TEMP/wda"
  echo "WDA=$(find "$RUNNER_TEMP/wda" -maxdepth 2 -name '*.app' | head -1)" >> "$GITHUB_ENV"
  nohup "$en/node_modules/.bin/appium" --address 127.0.0.1 --port 4723 --log-level info:info --log "$salida/appium.log" --allow-insecure '*:*' > /dev/null 2>&1 &
}
telefono() {
  xcrun simctl list runtimes
  local udid
  udid=$("$raiz/pruebas/telefonos/preparar-ios.sh" "Carta comensal")
  echo "UDID=$udid" >> "$GITHUB_ENV"
  xcrun simctl bootstatus "$udid"
}

echo "127.0.0.1 carta.test panel.carta.test" | sudo tee -a /etc/hosts > /dev/null
partes=(base_de_datos producto appium telefono)
pids=()
for parte in "${partes[@]}"; do
  ( SECONDS=0; set -e; "$parte" > "$salida/preparar/$parte.log" 2>&1; echo "✓ $parte: ${SECONDS} s" ) &
  pids+=($!)
done
mal=0
for i in "${!pids[@]}"; do
  wait "${pids[$i]}" || { mal=1; echo "✗ ${partes[$i]}"; tail -40 "$salida/preparar/${partes[$i]}.log"; }
done
grep -h "iOS" "$salida/preparar/telefono.log" || true
exit $mal
