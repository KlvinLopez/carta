#!/usr/bin/env bash
# Enciende el Android ya creado y espera a que esté listo para usarse, en español (T-4.100).
# Uso: encender-android.sh [imagen que ve la cámara, en PNG]
set -euo pipefail
sdk=${ANDROID_HOME:-/usr/local/lib/android/sdk}
adb="$sdk/platform-tools/adb"
if [ -n "${1:-}" ]; then
  # La cámara de atrás ve un cuarto en 3D con dos carteles, «wall» y «table», los únicos que la consola del emulador sabe
  # cambiar. Aquí «wall» se cuelga justo enfrente del teléfono, en blanco; el guion lo cambia con `adb emu virtualscene-image wall`.
  [ -f "$1" ] || python3 -c "import struct,sys,zlib
def t(n,d): return struct.pack('>I',len(d))+n+d+struct.pack('>I',zlib.crc32(n+d))
l=1024
open(sys.argv[1],'wb').write(b'\x89PNG\r\n\x1a\n'+t(b'IHDR',struct.pack('>IIBBBBB',l,l,8,0,0,0,0))+t(b'IDAT',zlib.compress((b'\0'+b'\xff'*l)*l))+t(b'IEND',b''))" "$1"
  cp "$1" "$sdk/emulator/resources/cartel.png"
  printf 'poster wall\nsize 1 1\nposition 0 0 -1.6\nrotation 0 0 0\ndefault cartel.png\n' > "$sdk/emulator/resources/Toren1BD.posters"
fi
SECONDS=0
# Lo que suena en el teléfono se escribe en este archivo; `oido.mjs` lo lee conforme crece.
export BOCINA="$CARTA_SALIDA/telefono.wav"
[ -z "${GITHUB_ENV:-}" ] || echo "BOCINA=$BOCINA" >> "$GITHUB_ENV"
QEMU_AUDIO_DRV=wav QEMU_WAV_PATH="$BOCINA" nohup "$sdk/emulator/emulator" -avd carta -no-window -no-snapshot -no-boot-anim -no-metrics \
  -gpu swiftshader_indirect -camera-back virtualscene -camera-front none > "$CARTA_SALIDA/emulador.log" 2>&1 &
emulador=$!
until [ "$("$adb" shell getprop sys.boot_completed 2> /dev/null | tr -d '\r')" = 1 ]; do
  if ! kill -0 "$emulador" 2> /dev/null || [ "$SECONDS" -gt 420 ]; then
    tail -40 "$CARTA_SALIDA/emulador.log"
    exit 1
  fi
  sleep 1
done
"$adb" shell settings put global window_animation_scale 0
"$adb" shell settings put global transition_animation_scale 0
"$adb" shell settings put global animator_duration_scale 0
"$adb" shell settings put system screen_off_timeout 1800000
"$adb" shell cmd locale set-app-locales com.android.chrome --locales es-MX || true
"$adb" shell getprop ro.build.version.release
"$adb" shell dumpsys package com.android.chrome | grep -m1 versionName || true # `grep` cierra antes de que acabe
"$adb" shell dumpsys package com.google.android.gms | grep -m1 versionName || true # `grep` cierra antes de que acabe
# Play Store actualiza Chrome por su cuenta a media prueba, y con eso lo cierra. Se queda encendida sólo donde hace falta:
# el lector de QR de Google se baja por ella, y sin ella los avisos no se confirmaron.
case "${GUION:-}" in
  android-camara | android-avisos) ;;
  *) "$adb" shell pm disable-user --user 0 com.android.vending || true ;;
esac
"$adb" shell cmd media_session volume --stream 3 --set 15 || true
echo "Android listo en ${SECONDS} s"
