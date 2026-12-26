# Qué hace un teléfono con lo que iba en camino cuando cambia la red (T-4.111)

26 de diciembre de 2026. Las tablas las escribe `pruebas/telefonos/red-informe.mjs` con lo que dejó cada corrida (resumido en el `.json` de al lado): ninguna cifra va a mano. Todo lo medido es en un **Android simulado** con su Chrome, contra una copia local con la semilla; ningún aparato de verdad. Es una medición: no cambia nada de Carta.

## En corto

<!-- en-corto -->

<!-- tabla:resumen -->
| Caso | Petición sin plazo: contestó / falló / colgada | Menú sin copia: contestó / falló / colgada | Con `offline` u `online` en la página |
|---|---|---|---|
| Nada cambia (control) | 20 / 0 / 0 | 10 / 0 / 0 | 0 de 20 |
| Modo avión 1 s | 0 / 20 / 0 | 0 / 10 / 0 | 20 de 20 |
| Modo avión 5 s | 0 / 20 / 0 | 0 / 10 / 0 | 20 de 20 |
| WiFi → datos | 13 / 7 / 0 | 7 / 3 / 0 | 20 de 20 |
| Datos → WiFi | 20 / 0 / 0 | 10 / 0 / 0 | 0 de 20 |
| WiFi apagado y encendido, sin datos | 0 / 20 / 0 | 0 / 10 / 0 | 20 de 20 |
| Red callada 5 s | 0 / 0 / 20 | 0 / 0 / 10 | 0 de 20 |
| Red callada 20 s | 0 / 0 / 20 | 0 / 0 / 10 | 0 de 20 |
<!-- /tabla:resumen -->

## Cómo se midió

El guion es `pruebas/telefonos/red.mjs`; los trabajos, `android-red-*` en `matriz.mjs`.

- **La red del teléfono es la del emulador.** Hasta ahora el Android llegaba a Carta por `adb reverse`, que no pasa por su WiFi: apagarlo no cortaba nada. Aquí llega por `10.0.2.2`, que es la máquina vista desde dentro del emulador.
- **Controles, al empezar y al terminar:** no hay ningún `adb reverse`; con el modo avión una petición nueva falla; con sólo datos llega; con sólo WiFi llega. Si al empezar no salen, el guion se detiene.
- **Cada vuelta:** Chrome recién arrancado; se abre la dirección de la mesa; el servidor retiene la petición del menú; 1.5 s después se cambia la red; 2 s después de que vuelve, el servidor contesta. Se mira hasta 30 s desde que volvió. En la red callada el servidor no contesta esa petición: su respuesta se perdió.
- **Junto a la del menú va una petición de control sin plazo propio** (`/health`, retenida igual): la app rinde las suyas a los 15 s (`PLAZO_MS`), así que sólo ésta dice qué hace el navegador por su cuenta.
- **Dos formas:** *sin copia*, quien acaba de escanear (sin worker ni copia del menú); *con worker y copia*, quien ya lo había visto. En la segunda la petición pasa por el service worker, que a los 4 s sirve la copia (red primero), así que se mira además la petición que el worker mandó a la red.
- **Lo que se pide y lo que se tarda no es lo mismo:** el guion pide cortes de 1, 5 o 20 s, pero las órdenes de `adb` tardan; lo que de verdad estuvo sin red está en la columna «Sin red» (en el control no se corta nada: esa cifra es sólo lo que tarda `adb`).
- **Parte 2:** el primer intento no se contesta nunca; la app lo rinde y reintenta sola. Desde ese reintento, cada petición del menú tarda 3 s en contestarse (supuesto), así que cancelar la que iba en camino cuesta lo que cuesta: la nueva empieza de cero. Con el reintento en camino se cambia la red y se cuentan los segundos, desde el cambio, hasta que se lee un platillo en la pantalla.

### Los controles

<!-- tabla:controles -->
| Trabajo | Android · Chrome | Controles que salieron | Los que no | Vueltas que no valieron | Código |
|---|---|---|---|---|---|
| [android-red-avion](https://github.com/KlvinLopez/carta/actions/runs/52018127395/job/160835951505) | 16 · 133.0.6943.137 | 14 de 14 | — | — | `1fc00e03` |
| [android-red-callada](https://github.com/KlvinLopez/carta/actions/runs/52018127395/job/160835951548) | 16 · 133.0.6943.137 | 12 de 12 | — | — | `1fc00e03` |
| [android-red-cambio](https://github.com/KlvinLopez/carta/actions/runs/52018127395/job/160835951583) | 16 · 133.0.6943.137 | 14 de 14 | — | — | `1fc00e03` |
<!-- /tabla:controles -->

## Parte 1 · Qué pasa con la petición

«Contestó», «falló» o «colgada» (nada 30 s después de volver la red). «La rindió la app»: la cortó su plazo de 15 s. Entre paréntesis, la mediana desde que volvió la red (negativa: acabó antes de que volviera).

<!-- tabla:parte1 -->
| Caso | Forma | Vueltas | La petición del menú de la página (mediana desde que volvió la red) | La del worker | Una petición sin plazo propio |  |
|---|---|---|---|---|---|---|
| Nada cambia (control) | Sin copia del menú | 10 | contestó 10 (2.1 s) | — | contestó 10 (2.0 s) | [corrida](https://github.com/KlvinLopez/carta/actions/runs/52018127395/job/160835951505) |
| Nada cambia (control) | Con worker y copia | 10 | contestó 2 (2.0 s) · contestó con la copia 8 (1.8 s) | contestó 10 (2.0 s) | contestó 10 (2.0 s) | [corrida](https://github.com/KlvinLopez/carta/actions/runs/52018127395/job/160835951505) |
| Modo avión 1 s | Sin copia del menú | 10 | falló `net::ERR_INTERNET_DISCONNECTED` 10 (-3.1 s) | — | falló `net::ERR_INTERNET_DISCONNECTED` 10 (-3.1 s) | [corrida](https://github.com/KlvinLopez/carta/actions/runs/52018127395/job/160835951505) |
| Modo avión 1 s | Con worker y copia | 10 | contestó con la copia 10 (-3.0 s) | falló `net::ERR_INTERNET_DISCONNECTED` 8 (-3.1 s) · falló `net::ERR_ADDRESS_UNREACHABLE` 2 (-2.9 s) | falló `net::ERR_INTERNET_DISCONNECTED` 8 (-3.1 s) · falló `net::ERR_ADDRESS_UNREACHABLE` 2 (-2.9 s) | [corrida](https://github.com/KlvinLopez/carta/actions/runs/52018127395/job/160835951505) |
| Modo avión 5 s | Sin copia del menú | 10 | falló `net::ERR_INTERNET_DISCONNECTED` 10 (-6.2 s) | — | falló `net::ERR_INTERNET_DISCONNECTED` 10 (-6.2 s) | [corrida](https://github.com/KlvinLopez/carta/actions/runs/52018127395/job/160835951505) |
| Modo avión 5 s | Con worker y copia | 10 | contestó con la copia 10 (-6.2 s) | falló `net::ERR_INTERNET_DISCONNECTED` 10 (-6.2 s) | falló `net::ERR_INTERNET_DISCONNECTED` 10 (-6.2 s) | [corrida](https://github.com/KlvinLopez/carta/actions/runs/52018127395/job/160835951505) |
| WiFi → datos | Sin copia del menú | 10 | falló `net::ERR_INTERNET_DISCONNECTED` 1 (-0.1 s) · contestó 7 (-0.1 s) · falló `net::ERR_NETWORK_CHANGED` 2 (-0.1 s) | — | falló `net::ERR_INTERNET_DISCONNECTED` 1 (-0.1 s) · contestó 7 (-0.1 s) · falló `net::ERR_NETWORK_CHANGED` 2 (-0.1 s) | [corrida](https://github.com/KlvinLopez/carta/actions/runs/52018127395/job/160835951583) |
| WiFi → datos | Con worker y copia | 10 | contestó 6 (-0.1 s) · contestó con la copia 4 (-0.2 s) | contestó 6 (-0.1 s) · falló `net::ERR_NETWORK_CHANGED` 1 (-0.2 s) · falló `net::ERR_ADDRESS_UNREACHABLE` 3 (-0.2 s) | contestó 6 (-0.1 s) · falló `net::ERR_NETWORK_CHANGED` 1 (-0.2 s) · falló `net::ERR_ADDRESS_UNREACHABLE` 3 (-0.2 s) | [corrida](https://github.com/KlvinLopez/carta/actions/runs/52018127395/job/160835951583) |
| Datos → WiFi | Sin copia del menú | 10 | contestó 10 (2.0 s) | — | contestó 10 (2.0 s) | [corrida](https://github.com/KlvinLopez/carta/actions/runs/52018127395/job/160835951583) |
| Datos → WiFi | Con worker y copia | 10 | contestó con la copia 10 (-2.2 s) | contestó 10 (2.0 s) | contestó 10 (2.0 s) | [corrida](https://github.com/KlvinLopez/carta/actions/runs/52018127395/job/160835951583) |
| WiFi apagado y encendido, sin datos | Sin copia del menú | 10 | falló `net::ERR_INTERNET_DISCONNECTED` 10 (-7.0 s) | — | falló `net::ERR_INTERNET_DISCONNECTED` 10 (-7.0 s) | [corrida](https://github.com/KlvinLopez/carta/actions/runs/52018127395/job/160835951583) |
| WiFi apagado y encendido, sin datos | Con worker y copia | 10 | contestó con la copia 10 (-7.1 s) | falló `net::ERR_INTERNET_DISCONNECTED` 10 (-7.1 s) | falló `net::ERR_INTERNET_DISCONNECTED` 10 (-7.1 s) | [corrida](https://github.com/KlvinLopez/carta/actions/runs/52018127395/job/160835951583) |
| Red callada 5 s | Sin copia del menú | 10 | la rindió la app 10 (8.2 s) | — | colgada 10 | [corrida](https://github.com/KlvinLopez/carta/actions/runs/52018127395/job/160835951548) |
| Red callada 5 s | Con worker y copia | 10 | contestó con la copia 10 (-2.8 s) | colgada 10 | colgada 10 | [corrida](https://github.com/KlvinLopez/carta/actions/runs/52018127395/job/160835951548) |
| Red callada 20 s | Sin copia del menú | 10 | la rindió la app 10 (-6.8 s) | — | colgada 10 | [corrida](https://github.com/KlvinLopez/carta/actions/runs/52018127395/job/160835951548) |
| Red callada 20 s | Con worker y copia | 10 | contestó con la copia 10 (-17.8 s) | colgada 10 | colgada 10 | [corrida](https://github.com/KlvinLopez/carta/actions/runs/52018127395/job/160835951548) |
<!-- /tabla:parte1 -->

### Lo que vio la página y lo que vio el servidor

«Se entregó entera» donde la página ya había fallado quiere decir que el servidor no se enteró del corte. En medio está el NAT del emulador, que puede no pasar el cierre: no dice qué pasaría en una red de verdad.

<!-- tabla:parte1vistos -->
| Caso | Forma | Sin red (mediana) | Red antes → después | Avisos que recibió la página (en cuántas vueltas) | La retenida, en el servidor | Peticiones del menú que llegaron (por vuelta) |
|---|---|---|---|---|---|---|
| Nada cambia (control) | Sin copia del menú | 0.5 s | WIFI → WIFI 10 | — | se entregó entera 10 | 1 10 |
| Nada cambia (control) | Con worker y copia | 0.3 s | WIFI → WIFI 10 | — | se entregó entera 10 | 1 10 |
| Modo avión 1 s | Sin copia del menú | 3.4 s | WIFI → WIFI 9 · WIFI → CELLULAR 1 | connection.change 10 · offline 10 · online 10 | se entregó entera 10 | 2 10 |
| Modo avión 1 s | Con worker y copia | 3.4 s | WIFI → WIFI 6 · WIFI → CELLULAR 4 | connection.change 10 · offline 10 · online 10 | se entregó entera 10 | 2 7 · 1 3 |
| Modo avión 5 s | Sin copia del menú | 6.6 s | WIFI → CELLULAR 10 | connection.change 10 · offline 10 · online 10 | se entregó entera 10 | 2 10 |
| Modo avión 5 s | Con worker y copia | 6.5 s | WIFI → CELLULAR 10 | connection.change 10 · offline 10 · online 10 | se entregó entera 10 | 2 10 |
| WiFi → datos | Sin copia del menú | 0.4 s | WIFI → CELLULAR 10 | connection.change 10 · offline 10 · online 10 | se entregó entera 10 | 2 8 · 1 2 |
| WiFi → datos | Con worker y copia | 0.4 s | WIFI → CELLULAR 10 | connection.change 10 · offline 10 · online 10 | se entregó entera 10 | 2 6 · 1 4 |
| Datos → WiFi | Sin copia del menú | 4.5 s | CELLULAR → WIFI 10 | connection.change 10 | se entregó entera 10 | 1 9 · 2 1 |
| Datos → WiFi | Con worker y copia | 4.5 s | CELLULAR → WIFI 10 | connection.change 10 | se entregó entera 10 | 1 10 |
| WiFi apagado y encendido, sin datos | Sin copia del menú | 7.3 s | WIFI → WIFI 10 | connection.change 10 · offline 10 · online 10 | se entregó entera 10 | 2 10 |
| WiFi apagado y encendido, sin datos | Con worker y copia | 7.4 s | WIFI → WIFI 10 | connection.change 10 · offline 10 · online 10 | se entregó entera 10 | 2 10 |
| Red callada 5 s | Sin copia del menú | 5.0 s | WIFI → WIFI 10 | connection.change 1 | se cerró sin entregarse 10 | 2 10 |
| Red callada 5 s | Con worker y copia | 5.0 s | WIFI → WIFI 10 | — | seguía abierta 10 | 1 10 |
| Red callada 20 s | Sin copia del menú | 20.0 s | WIFI → WIFI 10 | — | se cerró sin entregarse 10 | 2 10 |
| Red callada 20 s | Con worker y copia | 20.0 s | WIFI → WIFI 10 | connection.change 1 | seguía abierta 10 | 1 10 |
<!-- /tabla:parte1vistos -->

### Red callada sin copia: cuánto espera quien acaba de escanear

El teléfono no se entera solo: quien corta es el plazo de la app (`PLAZO_MS`, **leído** en `comensal/entrada/servicio.ts`), y ahí la pantalla dice que no pudo (la pantalla en sí no se anotó). El menú llega con el reintento solo, que sale unos 8 s después (`useReintentoSolo`, **leído**). Esa primera carga y ese reintento son el mismo código en `master` y en el PR 248 (**leído**: el PR 248 cambia qué se hace al volver la red o la pestaña, y aquí no hay ninguna de las dos).

<!-- tabla:calladaespera -->
| Caso | Vueltas | De mandar la petición a que la app la corta: mediana (mín – máx) | De volver la red a que llega el menú: mediana (mín – máx) | Sin menú 30 s después de volver la red |  |
|---|---|---|---|---|---|
| Red callada 5 s | 10 | 15.0 s (14.9 s – 15.0 s) | 16.7 s (14.7 s – 17.3 s) | 0 | [corrida](https://github.com/KlvinLopez/carta/actions/runs/52018127395/job/160835951548) |
| Red callada 20 s | 10 | 15.0 s (14.8 s – 15.0 s) | 1.8 s (0.2 s – 3.3 s) | 1 | [corrida](https://github.com/KlvinLopez/carta/actions/runs/52018127395/job/160835951548) |
<!-- /tabla:calladaespera -->

### Red callada con la copia a la vista: el menú deja de llegar al servidor

Cada vez que la página volvió a pedir el menú y dio tiempo a contestarle, recibió la copia; ninguna de esas peticiones llegó al servidor antes de acabar la vuelta. No se sabe cuánto más habría durado. La causa no está medida: el worker no corta la petición que mandó a la red cuando sirve la copia (**leído** en `frontend/src/sw.ts` y `pwa/rutas.ts`), y una hipótesis, sin comprobar, es que Chrome deja en cola las siguientes a la misma dirección mientras aquélla siga abierta.

<!-- tabla:calladacopia -->
| Caso | Vueltas | Veces que la página volvió a pedir el menú (por vuelta) | Llegaron al servidor, además de la retenida | De la llegada de la retenida a la última de esas peticiones |  |
|---|---|---|---|---|---|
| Red callada 5 s | 10 | 4 | 0 | 36.0 s – 36.0 s | [corrida](https://github.com/KlvinLopez/carta/actions/runs/52018127395/job/160835951548) |
| Red callada 20 s | 10 | 5 – 6 | 0 | 44.0 s – 52.0 s | [corrida](https://github.com/KlvinLopez/carta/actions/runs/52018127395/job/160835951548) |
<!-- /tabla:calladacopia -->

## Parte 2 · Cuánto tarda en verse el menú

<!-- tabla:parte2 -->
_No medido._
<!-- /tabla:parte2 -->

## Lo que esto no mide

- **El iPhone: no medido.** Al simulador de iOS no se le puede cambiar la red (usa la de la Mac, que no se apaga), así que sólo se podía imitar la red callada; y sin un `online` que simular, esa medida no distingue `master` del PR 248. Nada de lo de arriba se traslada a un iPhone.
- **Cambiar de app y volver: no medido.** **Leído** en `compartido/eventos/sondeo.ts`: con la página oculta el reintento solo cancela lo que va en camino, y al mostrarse vuelve a pedir. Eso vale para el reintento, no para la primera carga.
- **Un radio de verdad.** La red del emulador es virtual: no hay antenas, cambio de torre, ni señal débil. El modo avión, el WiFi y los datos son los interruptores de Android de verdad; lo que hay al otro lado, no.
- **La red callada** se hace en el servidor: deja de contestar sin cerrar. No imita las retransmisiones de TCP contra un camino muerto, porque del teléfono al emulador todo sigue llegando.
- **HTTP/1.1 sobre TCP.** Producción va detrás de Cloudflare, con HTTP/2 y HTTP/3; con HTTP/3 (QUIC) una conexión puede sobrevivir a un cambio de red, y varias peticiones comparten una conexión. No se midió.
- **El depurador de Chrome va puesto** (sólo escucha la red). Mantiene vivo el worker, que sin él Android podría dormir.
- **Un solo Android** (la versión de la tabla de controles) y el Chrome que trae esa imagen. Otros fabricantes suspenden la app de otra manera.
