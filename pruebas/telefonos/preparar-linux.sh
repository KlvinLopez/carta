#!/usr/bin/env bash
# Deja lista una máquina de Linux de GitHub para el Android simulado (T-4.100): PostgreSQL, el build, el emulador con
# Google Play, una bocina virtual y lo que la cámara va a ver. Todo a la vez; cada parte dice cuánto tardó.
set -euo pipefail
raiz=$(cd "$(dirname "$0")/../.." && pwd)
salida=${CARTA_SALIDA:?}
mkdir -p "$salida/preparar"
sdk=${ANDROID_HOME:-/usr/local/lib/android/sdk}
# Las dos herramientas no buscan en la misma carpeta si no se les dice.
export ANDROID_AVD_HOME="$HOME/.android/avd"
mkdir -p "$ANDROID_AVD_HOME"
echo "ANDROID_AVD_HOME=$ANDROID_AVD_HOME" >> "$GITHUB_ENV"
imagen="system-images;${ANDROID_IMAGEN:-android-36;google_apis_playstore;x86_64}"

base_de_datos() {
  sudo systemctl start postgresql.service
  sudo -u postgres psql -qc "create role carta superuser login password 'carta_ci'" -c "create database carta_test owner carta"
}
producto() {
  # `CARTA_PRODUCTO` es otra copia de Carta (otra rama) que se prueba con estos mismos guiones.
  cd "${CARTA_PRODUCTO:-$raiz}"
  uv sync --locked
  npm --prefix frontend ci --no-audit --no-fund
  # La configuración pública de un proyecto de acceso que no existe: la dueña entra con el proveedor simulado.
  VITE_FIREBASE_API_KEY=clave-falsa-de-guion VITE_FIREBASE_AUTH_DOMAIN="$(node --input-type=module -e "import('$PWD/frontend/scripts/google.mjs').then((m) => console.log(m.DOMINIO_DE_ACCESO))")" \
    VITE_FIREBASE_PROJECT_ID=carta-guion VITE_FIREBASE_APP_ID=1:1:web:guion npm --prefix frontend run build
}
herramientas() {
  # Playwright sólo para que `comun.mjs` arranque: aquí nadie abre sus navegadores.
  PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 npm install --prefix "$RUNNER_TEMP/npm" --no-save --no-audit --no-fund playwright@1.63.0
  echo "NODE_PATH=$RUNNER_TEMP/npm/node_modules" >> "$GITHUB_ENV"
}
bocina() {
  sudo apt-get update -q
  sudo apt-get install -y -q --no-install-recommends pulseaudio pulseaudio-utils
  pulseaudio --start --exit-idle-time=-1
  # El emulador trae su propia biblioteca de sonido y no encuentra la dirección de siempre: se le abre una con nombre fijo.
  pactl load-module module-native-protocol-unix auth-anonymous=1 socket=/tmp/bocina.sock
  pactl load-module module-null-sink sink_name=bocina
  pactl set-default-sink bocina
  pactl info
}
telefono() {
  # GitHub sí presta la aceleración (KVM), pero hay que abrirla: https://github.blog/changelog/2024-04-02-github-actions-hardware-accelerated-android-virtualization-now-available/
  echo 'KERNEL=="kvm", GROUP="kvm", MODE="0666", OPTIONS+="static_node=kvm"' | sudo tee /etc/udev/rules.d/99-kvm4all.rules
  sudo udevadm control --reload-rules
  sudo udevadm trigger --name-match=kvm
  local admin="$sdk/cmdline-tools/latest/bin"
  (yes || true) | "$admin/sdkmanager" --licenses > /dev/null
  "$admin/sdkmanager" --install emulator platform-tools "$imagen" > "$salida/preparar/sdkmanager.log" 2>&1
  echo no | "$admin/avdmanager" create avd -n carta -k "$imagen" -d pixel_7 --force
  local config="$ANDROID_AVD_HOME/carta.avd/config.ini"
  # Sin teclado físico (así sale el de la pantalla) y con espacio para lo que Google Play descargue.
  { echo "hw.keyboard=no"; echo "hw.ramSize=4096"; echo "disk.dataPartition.size=8G"; } >> "$config"
}

partes=(base_de_datos producto herramientas bocina telefono)
pids=()
for parte in "${partes[@]}"; do
  ( SECONDS=0; set -e; "$parte" > "$salida/preparar/$parte.log" 2>&1; echo "✓ $parte: ${SECONDS} s" ) &
  pids+=($!)
done
mal=0
for i in "${!pids[@]}"; do
  wait "${pids[$i]}" || { mal=1; echo "✗ ${partes[$i]}"; tail -40 "$salida/preparar/${partes[$i]}.log"; }
done
[ $mal = 1 ] || "$sdk/emulator/emulator" -version | head -1 # necesita la biblioteca de sonido: después de «bocina»
cat "$sdk/emulator/resources/Toren1BD.posters" || true
echo "PATH ya trae adb: $(command -v adb || echo no)"
exit $mal
