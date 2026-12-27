#!/usr/bin/env bash
# Enciende el Android ya creado y espera a que esté listo para usarse, en español (T-4.100).
# Uso: encender-android.sh [imagen que ve la cámara, en PNG]. Con `DOS_TELEFONOS=1` enciende dos.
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
# La llave de `adb` se crea aquí. Si la crean a la vez el emulador y este guion, el teléfono dice «unauthorized» para siempre.
"$adb" start-server > /dev/null 2>&1
# Lo que suena en el teléfono se escribe en este archivo; `oido.mjs` lo lee conforme crece.
export BOCINA="$CARTA_SALIDA/telefono.wav"
[ -z "${GITHUB_ENV:-}" ] || echo "BOCINA=$BOCINA" >> "$GITHUB_ENV"
series=(emulator-5554)
[ "${DOS_TELEFONOS:-}" != 1 ] || series+=(emulator-5556)
encender() { # serie, y dónde escribe lo que suena
  local molde=carta
  [ "$1" = emulator-5554 ] || molde=carta2
  QEMU_AUDIO_DRV=wav QEMU_WAV_PATH="$2" nohup "$sdk/emulator/emulator" -avd "$molde" -port "${1#emulator-}" -no-window -no-snapshot -no-boot-anim -no-metrics \
    -gpu swiftshader_indirect -camera-back virtualscene -camera-front none > "$CARTA_SALIDA/$1.log" 2>&1 &
}
esperar_y_preparar() { # serie, y su proceso
  local tel=("$adb" -s "$1")
  until [ "$("${tel[@]}" shell getprop sys.boot_completed 2> /dev/null | tr -d '\r')" = 1 ]; do
    if ! kill -0 "$2" 2> /dev/null || [ "$SECONDS" -gt 420 ]; then
      tail -40 "$CARTA_SALIDA/$1.log"
      return 1
    fi
    sleep 1
  done
  "${tel[@]}" shell settings put global window_animation_scale 0
  "${tel[@]}" shell settings put global transition_animation_scale 0
  "${tel[@]}" shell settings put global animator_duration_scale 0
  "${tel[@]}" shell settings put system screen_off_timeout 1800000
  # «System UI isn't responding» sale cuando la máquina se ahoga al arrancar, y tapa lo que se prueba.
  "${tel[@]}" shell settings put global hide_error_dialogs 1
  "${tel[@]}" shell cmd locale set-app-locales com.android.chrome --locales es-MX || true
  "${tel[@]}" shell getprop ro.build.version.release
  "${tel[@]}" shell dumpsys package com.android.chrome | grep -m1 versionName || true # `grep` cierra antes de que acabe
  "${tel[@]}" shell dumpsys package com.google.android.gms | grep -m1 versionName || true # `grep` cierra antes de que acabe
  # Play Store actualiza Chrome por su cuenta a media prueba, y con eso lo cierra. Se queda encendida sólo donde hace
  # falta: el lector de QR de Google se baja por ella, y sin ella los avisos no se confirmaron.
  case "${GUION:-}" in
    android-camara | android-avisos) ;;
    *) "${tel[@]}" shell pm disable-user --user 0 com.android.vending || true ;;
  esac
  "${tel[@]}" shell cmd media_session volume --stream 3 --set 15 || true
}
# Uno después del otro: juntos se pelean por la máquina al arrancar.
for serie in "${series[@]}"; do
  encender "$serie" "$([ "$serie" = emulator-5554 ] && echo "$BOCINA" || echo "$CARTA_SALIDA/$serie.wav")"
  esperar_y_preparar "$serie" $!
done
# Donde Play Store se queda encendida, a los pocos minutos actualiza los servicios de Google, y el Chrome que ya los está
# usando se reinicia solo («forcing restart») a media prueba (T-4.111). Se espera a que acabe antes de abrirlo: no se apaga
# nada, el teléfono queda como uno al día. Si no llega en 5 minutos se sigue y se dice; la prueba lo comprueba al final.
case "${GUION:-}" in
  android-camara | android-avisos)
    for serie in "${series[@]}"; do
      desde=$SECONDS
      until [[ "$("$adb" -s "$serie" shell pm path com.google.android.gms)" == *package:/data/app/* ]] || [ $((SECONDS - desde)) -gt 300 ]; do sleep 5; done
      if [[ "$("$adb" -s "$serie" shell pm path com.google.android.gms)" == *package:/data/app/* ]]; then
        echo "Servicios de Google ya actualizados (se esperó $((SECONDS - desde)) s)"
        sleep 30 # lo que los usaba se reinicia unos segundos después
      else
        echo "Sin actualización de los servicios de Google tras $((SECONDS - desde)) s: puede llegar a media prueba"
      fi
      "$adb" -s "$serie" shell dumpsys package com.google.android.gms | grep -m1 versionName || true # `grep` cierra antes de que acabe
    done
    ;;
esac
# Recién encendido pone a trabajar todo a la vez: se espera a que la máquina tenga la mitad libre.
libre() { vmstat 1 4 | tail -3 | awk '{ s += $15 } END { print int(s / 3) }'; }
calma=$((SECONDS + 120))
until [ "$(libre)" -gt 50 ] || [ "$SECONDS" -gt "$calma" ]; do :; done
echo "Android listo en ${SECONDS} s"
