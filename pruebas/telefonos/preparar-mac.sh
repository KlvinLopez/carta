#!/usr/bin/env bash
# Deja lista una máquina de macOS de GitHub para los teléfonos simulados (T-4.100): PostgreSQL, el build, Appium y el
# iPhone, todo a la vez. Cada parte escribe su registro y dice cuánto tardó; si una falla, enseña su cola.
set -euo pipefail
raiz=$(cd "$(dirname "$0")/../.." && pwd)
salida=${CARTA_SALIDA:?}
mkdir -p "$salida/preparar" "$APPIUM_HOME"
# El ayudante de Appium que se instala en el iPhone simulado. Es el que pide `appium-xcuitest-driver` en `package-lock.json`:
# al subir uno se sube el otro, y la suma se vuelve a sacar con `shasum -a 256` del archivo que publica Appium.
WDA_VERSION=17.3.2
WDA_SUMA=55d7622ada14397670b1158efe8c1863383baa44ba7e13e331447809e60dc729
grep -q "\"appium-webdriveragent\": \"$WDA_VERSION\"" "$raiz/pruebas/telefonos/herramientas/package-lock.json"

base_de_datos() {
  brew install --quiet postgresql@16 && touch "$RUNNER_TEMP/brew-libre"
  local bin
  bin="$(brew --prefix postgresql@16)/bin"
  echo "$bin" >> "$GITHUB_PATH"
  "$bin/initdb" -D "$RUNNER_TEMP/pg" -U carta --auth=trust -E UTF8 --locale=C
  "$bin/pg_ctl" -D "$RUNNER_TEMP/pg" -l "$salida/preparar/pg.log" -o "-c listen_addresses=localhost -c fsync=off" -w start
  "$bin/createdb" -h localhost -U carta carta_test
}
producto() {
  # `CARTA_PRODUCTO` es otra copia de Carta (otra rama) que se prueba con estos mismos guiones.
  cd "${CARTA_PRODUCTO:-$raiz}"
  uv sync --locked
  [ -f frontend/dist/index.html ] # el build lo trae hecho el flujo
}
appium() {
  # Todo con su suma: los paquetes, por `package-lock.json`; el ayudante que se instala en el iPhone, por la de aquí abajo.
  # Playwright sólo para que `comun.mjs` arranque: aquí nadie abre sus navegadores.
  cp "$raiz"/pruebas/telefonos/herramientas/package*.json "$APPIUM_HOME/"
  (cd "$APPIUM_HOME" && PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 npm ci --no-audit --no-fund)
  echo "NODE_PATH=$APPIUM_HOME/node_modules" >> "$GITHUB_ENV"
  "$APPIUM_HOME/node_modules/.bin/appium" driver list --installed
  mkdir -p "$RUNNER_TEMP/wda"
  curl -fsSL --retry 3 -o "$RUNNER_TEMP/wda.zip" "https://github.com/appium/appium-ios/releases/download/appium-webdriveragent@$WDA_VERSION/WebDriverAgentRunner-Build-Sim-arm64.zip"
  echo "$WDA_SUMA  $RUNNER_TEMP/wda.zip" | shasum -a 256 -c -
  unzip -q "$RUNNER_TEMP/wda.zip" -d "$RUNNER_TEMP/wda"
  echo "WDA=$RUNNER_TEMP/wda/WebDriverAgentRunner-Runner.app" >> "$GITHUB_ENV"
  nohup "$APPIUM_HOME/node_modules/.bin/appium" --address 127.0.0.1 --port 4723 --log-level info:info --log "$salida/appium.log" --allow-insecure '*:*' > /dev/null 2>&1 &
}
telefono() {
  xcrun simctl list runtimes
  local udid
  udid=$("$raiz/pruebas/telefonos/preparar-ios.sh" "Carta comensal" "${MODELO:-}" "${VERSION_DE_IOS:-}")
  echo "UDID=$udid" >> "$GITHUB_ENV"
  if [ "${DOS_TELEFONOS:-}" = 1 ]; then
    udid=$("$raiz/pruebas/telefonos/preparar-ios.sh" "Carta mesero" "${MODELO:-}" "${VERSION_DE_IOS:-}")
    echo "UDID2=$udid" >> "$GITHUB_ENV"
  fi
}

echo "127.0.0.1 carta.test panel.carta.test identitytoolkit.googleapis.com securetoken.googleapis.com apis.google.com" | sudo tee -a /etc/hosts > /dev/null
oido() {
  # Una tarjeta de sonido que sólo existe en el sistema: lo que suena en el teléfono se puede grabar.
  # Dos `brew` a la vez se niegan entre sí: primero el de PostgreSQL.
  until [ -f "$RUNNER_TEMP/brew-libre" ]; do [ $SECONDS -lt 300 ]; sleep 1; done
  brew install --quiet ffmpeg
  brew install --quiet --cask blackhole-2ch
  brew install --quiet switchaudio-osx
  sudo killall coreaudiod || true
  local limite=$((SECONDS + 60))
  until SwitchAudioSource -a | grep -q BlackHole; do [ $SECONDS -lt $limite ]; sleep 1; done
  SwitchAudioSource -t output -s "BlackHole 2ch"
  SwitchAudioSource -t input -s "BlackHole 2ch"
  SwitchAudioSource -t system -s "BlackHole 2ch" || true
  SwitchAudioSource -a
}
# Qué se come la máquina mientras corre todo: con tres núcleos y 7 GB, un teléfono congelado casi siempre es esto.
nohup bash -c 'while :; do date -u +%H:%M:%S; sysctl -n vm.loadavg vm.swapusage; top -l 2 -n 7 -o cpu -stats command,cpu,mem | tail -7; sleep 12; done' > "$salida/maquina.log" 2>&1 &
sudo mdutil -a -i off > /dev/null 2>&1 || true # el buscador del sistema indexa cada teléfono nuevo
partes=(base_de_datos producto appium telefono)
[ "${CARTA_CON_OIDO:-}" = 1 ] && partes+=(oido)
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
[ $mal = 0 ] || exit 1
# Con la máquina ya libre, Safari se abre una vez: su primer arranque puede pasar del minuto que espera Appium.
SECONDS=0
while read -r udid; do xcrun simctl launch "$udid" com.apple.mobilesafari; done < "$RUNNER_TEMP/iphones"
until [ "$(top -l 2 -n 0 | awk '/CPU usage/ { libre = $7 } END { print int(libre) }')" -gt 40 ] || [ $SECONDS -gt 200 ]; do sleep 1; done
echo "✓ Safari abierto una vez y la máquina en calma: ${SECONDS} s"
