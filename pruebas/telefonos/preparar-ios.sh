#!/usr/bin/env bash
# Crea y enciende un iPhone simulado, en español de México y con el teclado de allá (T-4.100).
# Uso: preparar-ios.sh <nombre> [modelo] [versión de iOS, p. ej. 26.5]. Imprime sólo el UDID.
set -euo pipefail
nombre=$1
modelo=${2:-iPhone 17}
version=${3:-}

runtime=$(xcrun simctl list runtimes -j | python3 -c '
import json, sys
pedida = sys.argv[1]
ios = [r for r in json.load(sys.stdin)["runtimes"] if r["platform"] == "iOS" and r["isAvailable"]]
if pedida:
    ios = [r for r in ios if r["version"].startswith(pedida)]
print(max(ios, key=lambda r: [int(n) for n in r["version"].split(".")])["identifier"])
' "$version")
udid=$(xcrun simctl create "$nombre" "$modelo" "$runtime")

# Antes del primer arranque: así no hace falta encenderlo dos veces.
preferencias="$HOME/Library/Developer/CoreSimulator/Devices/$udid/data/Library/Preferences"
mkdir -p "$preferencias"
defaults write "$preferencias/.GlobalPreferences" AppleLanguages -array es-MX
defaults write "$preferencias/.GlobalPreferences" AppleLocale -string es_MX
defaults write "$preferencias/.GlobalPreferences" AppleKeyboards -array "es_MX@sw=QWERTY-Spanish;hw=Automatic"
# Sin el aviso de «desliza para escribir», que tapa el teclado la primera vez.
defaults write "$preferencias/com.apple.keyboard.preferences" DidShowContinuousPathIntroduction -bool true
defaults write com.apple.iphonesimulator ConnectHardwareKeyboard -bool false

xcrun simctl boot "$udid" >&2
xcrun simctl bootstatus "$udid" -b >&2
# El primer arranque reescribe esas preferencias: otra vez, ya encendido, y se reinicia sólo la pantalla de inicio.
xcrun simctl spawn "$udid" defaults write -g AppleLanguages -array es-MX >&2
xcrun simctl spawn "$udid" defaults write -g AppleLocale -string es_MX >&2
xcrun simctl spawn "$udid" launchctl stop com.apple.SpringBoard >&2 || true
# Quien habla con los avisos de Apple insiste sin parar y se come media máquina: se queda sólo donde se prueban.
if [ "${GUION:-}" != iphone-avisos ]; then
  xcrun simctl spawn "$udid" launchctl remove com.apple.apsd >&2 || true
  xcrun simctl spawn "$udid" launchctl list | grep -i apsd >&2 || echo "apsd: apagado" >&2
fi
[ "${SIMULADOR_A_LA_VISTA:-}" = 1 ] && open -a Simulator --args -CurrentDeviceUDID "$udid" >&2
echo "$udid" | tee -a "${RUNNER_TEMP:-/tmp}/iphones"
