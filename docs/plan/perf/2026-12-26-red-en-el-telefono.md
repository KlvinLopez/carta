# Qué hace un teléfono con lo que iba en camino cuando cambia la red (T-4.111)

26 de diciembre de 2026. Las tablas las escribe `pruebas/telefonos/red-informe.mjs` con lo que dejó cada corrida (resumido en el `.json` de al lado): ninguna cifra va a mano. Todo lo medido es en un **Android simulado** con su Chrome, contra una copia local con la semilla; ningún aparato de verdad. Es una medición: no cambia nada de Carta.

## En corto

<!-- en-corto -->

## Cómo se midió

El guion es `pruebas/telefonos/red.mjs`; los trabajos, `android-red-*` en `matriz.mjs`.

- **La red del teléfono es la del emulador.** Hasta ahora el Android llegaba a Carta por `adb reverse`, que no pasa por su WiFi: apagarlo no cortaba nada. Aquí llega por `10.0.2.2`, que es la máquina vista desde dentro del emulador.
- **Controles, al empezar y al terminar:** no hay ningún `adb reverse`; con el modo avión una petición nueva falla; con sólo datos llega; con sólo WiFi llega. Si al empezar no salen, el guion se detiene.
- **Cada vuelta:** Chrome recién arrancado; se abre la dirección de la mesa; el servidor retiene la petición del menú; 1.5 s después se cambia la red; 2 s después de que vuelve, el servidor contesta. Se mira hasta 30 s desde que volvió. En la red callada el servidor no contesta esa petición: su respuesta se perdió.
- **Junto a la del menú va una petición de control sin plazo propio** (`/health`, retenida igual): la app rinde las suyas a los 15 s (`PLAZO_MS`), así que sólo ésta dice qué hace el navegador por su cuenta.
- **Dos formas:** *sin copia*, quien acaba de escanear (sin worker ni copia del menú); *con worker y copia*, quien ya lo había visto. En la segunda la petición pasa por el service worker, que a los 4 s sirve la copia (red primero), así que se mira además la petición que el worker mandó a la red.
- **Parte 2:** el primer intento no se contesta nunca; la app lo rinde y reintenta sola; con ese reintento en camino se cambia la red, y el servidor contesta 1 s después de que vuelve. Se cuentan los segundos hasta que se lee un platillo en la pantalla.

### Los controles

<!-- tabla:controles -->
<!-- /tabla:controles -->

## Parte 1 · Qué pasa con la petición

«Contestó», «falló» o «colgada» (nada 30 s después de volver la red). «La rindió la app»: la cortó su plazo de 15 s. Entre paréntesis, la mediana desde que volvió la red (negativa: acabó antes de que volviera).

<!-- tabla:parte1 -->
<!-- /tabla:parte1 -->

### Lo que vio la página y lo que vio el servidor

<!-- tabla:parte1vistos -->
<!-- /tabla:parte1vistos -->

## Parte 2 · Cuánto tarda en verse el menú

<!-- tabla:parte2 -->
<!-- /tabla:parte2 -->

## iPhone

<!-- iphone -->

## Lo que esto no mide

- **Un radio de verdad.** La red del emulador es virtual: no hay antenas, cambio de torre, ni señal débil. El modo avión, el WiFi y los datos son los interruptores de Android de verdad; lo que hay al otro lado, no.
- **La red callada** se hace en el servidor: deja de contestar sin cerrar. No imita las retransmisiones de TCP contra un camino muerto, porque del teléfono al emulador todo sigue llegando.
- **HTTP/1.1 sobre TCP.** Producción va detrás de Cloudflare, con HTTP/2 y HTTP/3; con HTTP/3 (QUIC) una conexión puede sobrevivir a un cambio de red, y varias peticiones comparten una conexión. No se midió.
- **El depurador de Chrome va puesto** (sólo escucha la red). Mantiene vivo el worker, que sin él Android podría dormir.
- **Un solo Android** (la versión de la tabla de controles) y el Chrome que trae esa imagen. Otros fabricantes suspenden la app de otra manera.
