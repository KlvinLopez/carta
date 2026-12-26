# Teléfonos simulados

Prueba Carta en Safari de verdad (dentro del simulador de iOS) y en Chrome de verdad (dentro de un emulador de Android con Google Play), en las máquinas gratis de GitHub, contra una copia local con la semilla. Qué comprueba y qué no puede comprobar está en [`docs/research/2026-12-26-pruebas-sin-telefono.md`](../../docs/research/2026-12-26-pruebas-sin-telefono.md).

## Cómo se corre

- **Con un push** a la rama del flujo `.github/workflows/telefonos.yml`. Corre todo. Para correr sólo algo, una línea en el mensaje del commit: `Teléfonos: ios-nota, android-camara`. Los nombres están en `matriz.mjs`.
- **A mano**, cuando el flujo esté en `master`: Actions → Teléfonos simulados → Run workflow, y en «solo», los mismos nombres.

Cada trabajo deja sus capturas y registros 14 días. **Los ve cualquiera:** todo sale de la semilla, y las llaves nacen y mueren dentro de la corrida.

## Las piezas

| Archivo | Qué hace |
|---|---|
| `matriz.mjs` | La lista de trabajos y cuál corre |
| `preparar-mac.sh`, `preparar-ios.sh` | La máquina de macOS y el iPhone |
| `preparar-linux.sh`, `encender-android.sh` | La máquina de Linux y el Android |
| `entorno.mjs`, `frente.mjs`, `servidor_con_avisos.py` | Carta en local, con HTTPS y sus dos direcciones |
| `ios.mjs`, `webdriver.mjs`, `simulador.mjs` | Manejar el iPhone, con Appium |
| `android.mjs` | Manejar el Android, con `adb` |
| `telefono.mjs`, `duena.mjs` | Lo que sirve para los dos |
| `vigia.mjs` | Cuándo dijo algo la pantalla, anotado desde la propia página |
| `oido.mjs` | Cuándo sonó el teléfono, en una bocina virtual |
| `qr.mjs` | El QR que se le pone enfrente a la cámara |
| `roto.mjs` | Carta rota a propósito, para los controles |
| `nota.mjs`, `mesero.mjs`, `mesa.mjs`, `panel.mjs`, `iphone-avisos.mjs`, `android-avisos.mjs`, `android-camara.mjs` | Los guiones |

## Reglas para un guion nuevo

- **Se toca el vidrio.** Los toques son gestos del sistema en un punto de la pantalla y el texto sale de las teclas. La página sólo se lee: un `click()` desde JavaScript no mueve el foco ni abre el teclado, que es justo lo que se quiere saber.
- **Cada comprobación lleva su control**: el mismo guion con Carta rota tiene que salir en rojo (`roto: '1'` en `matriz.mjs`).
- **Los tiempos los anota la página** (`vigia.mjs`). Preguntar desde fuera mide lo que tarda la pregunta.
- **Nada de staging.** Sin secretos en el flujo y sin direcciones de verdad.
