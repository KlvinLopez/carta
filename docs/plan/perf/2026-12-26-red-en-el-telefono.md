# Qué hace un teléfono con lo que iba en camino cuando cambia la red (T-4.111)

26 de diciembre de 2026. Las tablas las escribe `pruebas/telefonos/red-informe.mjs` con lo que dejó cada corrida (resumido en el `.json` de al lado): ninguna cifra va a mano. Todo lo medido es en un **Android simulado** con su Chrome, contra una copia local con la semilla; ningún aparato de verdad. Es una medición: no cambia nada de Carta.

## El arreglo de T-4.123, en el teléfono

28 de diciembre de 2026. El frontend del arreglo (`0c37928e`) contra el de `master` (`b82f5bc`), cada caso con su control en [la misma corrida](https://github.com/KlvinLopez/carta/actions/runs/52302345070), con el servidor de `master` en los dos. Android simulado. Las cifras, en las tablas de abajo.

- **Con el reintento en camino y la red callada, el menú se ve mucho antes que en `master`, y llega del servidor**; en `master` lo que se ve es la copia.
- **Con la copia a la vista, sí llegan al servidor peticiones además de la retenida, salvo en las vueltas con una petición ajena más colgada**; en `master` sólo llegaron en la vuelta con una ajena menos, y ahí la página siguió con la copia.
- **Con modo avión y de WiFi a datos, desde que vuelve la red las medianas no se distinguen de las de `master`**, y el caso que el arreglo cambia (`online` antes del fallo) salió una vez con el arreglo (volvió a pedir al momento) y ninguna en `master`, así que aquí no quedó comparado.
- **Peor que en `master`: una vuelta de WiFi a datos tardó más que cualquiera de `master` en esta corrida.** El reintento que salió al oír `online` falló y el arreglo lo repitió poco después; `master` no se topó con ese caso aquí (**leído**: le pasaría igual y sin repetir; el PR 248, que no repetía, tardó mucho más en él, parte 2).
- **No se midió** un iPhone, ni cuánto se parece «la red callada» a una mala señal: es un modelo en que el servidor nunca contesta lo que iba en camino, sin pérdida de paquetes ni retransmisiones. Tampoco HTTP/2 ni HTTP/3, ni un menú que tarde en empezar a llegar más que el corte del worker.

De los tres supuestos del arreglo (**leídos** en `useReintentoSolo.ts` y `pwa/rutas.ts`), el corte del worker a los 12 s actuó en las vueltas de la red callada, la repetición a 1 s se usó en una sola vuelta y la de 2 s en ninguna.

### Con el reintento en camino

Se cuenta como en la parte 2. Lo que aún espera el arreglo con la red callada es el retroceso del reintento solo: ahí no hay `online` que oír (**leído**).

<!-- tabla:arreglo-persona -->
| Caso | Código | Vueltas | De volver la red a ver el menú: mediana | Desde el cambio: mediana | El menú que se vio llegó de | Cada vuelta, de menor a mayor (s) | No se vio en 90 s | Peticiones del menú que llegaron tras el cambio (por vuelta) | Con el worker al mando |  |
|---|---|---|---|---|---|---|---|---|---|---|
| Modo avión 1 s | T-4.123 (`0c37928e`) | 10 | 2.9 s | 6.26 s | el servidor ×10 | 2.8 · 2.9 · 2.9 · 2.9 · 2.9 · 2.9 · 2.9 · 3.0 · 3.0 · 3.0 | 0 | 1 ×10 | 10 | [corrida](https://github.com/KlvinLopez/carta/actions/runs/52302345070/job/161752176394) |
| Modo avión 1 s | `master` | 10 | 2.9 s | 6.23 s | el servidor ×10 | 2.9 · 2.9 · 2.9 · 2.9 · 2.9 · 2.9 · 3.0 · 3.0 · 3.0 · 3.0 | 0 | 1 ×10 | 10 | [corrida](https://github.com/KlvinLopez/carta/actions/runs/52302345070/job/161752176466) |
| WiFi → datos | T-4.123 (`0c37928e`) | 10 | 2.9 s | 3.33 s | el servidor ×10 | 2.9 · 2.9 · 2.9 · 2.9 · 2.9 · 2.9 · 3.0 · 3.0 · 3.0 · 4.0 | 0 | 1 ×10 | 10 | [corrida](https://github.com/KlvinLopez/carta/actions/runs/52302345070/job/161752176394) |
| WiFi → datos | `master` | 10 | 3.0 s | 3.32 s | el servidor ×10 | 2.9 · 3.0 · 3.0 · 3.0 · 3.0 · 3.0 · 3.0 · 3.0 · 3.0 · 3.0 | 0 | 1 ×10 | 10 | [corrida](https://github.com/KlvinLopez/carta/actions/runs/52302345070/job/161752176466) |
| Red callada 5 s | T-4.123 (`0c37928e`) | 10 | 24.6 s | 29.61 s | el servidor ×10 | 21.9 · 22.3 · 22.6 · 23.4 · 24.1 · 25.2 · 25.5 · 26.3 · 26.5 · 27.9 | 0 | 1 ×10 | 10 | [corrida](https://github.com/KlvinLopez/carta/actions/runs/52302345070/job/161752176379) |
| Red callada 5 s | `master` | 10 | 78.7 s | 83.66 s | la copia ×10 | 71.2 · 74.3 · 76.5 · 77.5 · 78.0 · 79.4 · 79.9 · 80.5 · 81.0 · 82.3 | 0 | 1 ×10 | 10 | [corrida](https://github.com/KlvinLopez/carta/actions/runs/52302345070/job/161752176477) |
<!-- /tabla:arreglo-persona -->

El tercer intento ya no espera detrás del que el worker no cortaba:

<!-- tabla:arreglo-tercero -->
| Código | Vueltas | De salir de la página el tercer intento a llegar al servidor: mediana (mín – máx) |  |
|---|---|---|---|
| T-4.123 (`0c37928e`) | 10 | 0.0 s (0.0 s – 0.0 s) | [corrida](https://github.com/KlvinLopez/carta/actions/runs/52302345070/job/161752176379) |
| `master` | 10 | 20.0 s (20.0 s – 20.5 s) | [corrida](https://github.com/KlvinLopez/carta/actions/runs/52302345070/job/161752176477) |
<!-- /tabla:arreglo-tercero -->

### Con la copia a la vista

La columna de la derecha es del montaje: con HTTP/1.1 las fotos y `sw.js` sin contestar ocupan conexiones (parte 1). «Ajenas» son ésas.

<!-- tabla:arreglo-copia -->
| Caso | Código | La petición del menú del worker | Cuánto duró desde que salió (mediana) | Vueltas en que llegó al servidor alguna petición además de la retenida | Esas peticiones, en total | Vueltas en que la página recibió un menú del servidor | De volver la red a ese menú: mediana (mín – máx) | Por número de otras peticiones colgadas: en cuántas llegó alguna |  |
|---|---|---|---|---|---|---|---|---|---|
| Red callada 5 s | T-4.123 (`0c37928e`) | falló `net::ERR_ABORTED` ×10 | 12.0 s | 10 de 10 | 10 | 10 de 10 | 5.7 s (5.3 s – 5.8 s) | 4: 10 de 10 | [corrida](https://github.com/KlvinLopez/carta/actions/runs/52302345070/job/161752176449) |
| Red callada 5 s | `master` | colgada ×10 | — | 0 de 10 | 0 | 0 de 10 | — | 4: 0 de 10 | [corrida](https://github.com/KlvinLopez/carta/actions/runs/52302345070/job/161752176401) |
| Red callada 20 s | T-4.123 (`0c37928e`) | falló `net::ERR_ABORTED` ×10 | 12.0 s | 8 de 10 | 18 | 8 de 10 | 6.2 s (6.1 s – 6.3 s) | 4: 8 de 8 · 5: 0 de 2 | [corrida](https://github.com/KlvinLopez/carta/actions/runs/52302345070/job/161752176449) |
| Red callada 20 s | `master` | colgada ×10 | — | 1 de 10 | 3 | 0 de 10 | — | 3: 1 de 1 · 4: 0 de 9 | [corrida](https://github.com/KlvinLopez/carta/actions/runs/52302345070/job/161752176401) |
<!-- /tabla:arreglo-copia -->

### `online` y el fallo

<!-- tabla:arreglo-orden -->
| Caso | Código | Parte | Fallaron | Falló antes de `online`: volvió a pedir al momento | Falló después: volvió a pedir al momento | Cada una de las de después |  |
|---|---|---|---|---|---|---|---|
| Modo avión 1 s | T-4.123 (`0c37928e`) | 2 | 10 | 10 de 10 | — | — | [corrida](https://github.com/KlvinLopez/carta/actions/runs/52302345070/job/161752176394) |
| Modo avión 1 s | `master` | 2 | 10 | 10 de 10 | — | — | [corrida](https://github.com/KlvinLopez/carta/actions/runs/52302345070/job/161752176466) |
| WiFi → datos | T-4.123 (`0c37928e`) | 2 | 4 | 3 de 3 | 1 de 1 | 20 ms: sí | [corrida](https://github.com/KlvinLopez/carta/actions/runs/52302345070/job/161752176394) |
| WiFi → datos | `master` | 2 | 3 | 3 de 3 | — | — | [corrida](https://github.com/KlvinLopez/carta/actions/runs/52302345070/job/161752176466) |
<!-- /tabla:arreglo-orden -->

Las vueltas de modo avión y WiFi → datos que tardaron más que la demora puesta:

<!-- tabla:arreglo-lentas -->
| Caso | Código | Al menú, desde que vuelve la red | `online`, desde el cambio | La que iba en camino, desde el cambio | Las siguientes, desde el cambio |  |
|---|---|---|---|---|---|---|
| WiFi → datos | T-4.123 (`0c37928e`) | 4.0 s | 313 ms | falló `net::ERR_FAILED` a los 306 ms | sale a los 0.3 s: falló `net::ERR_FAILED` → sale a los 1.3 s: contestó | [corrida](https://github.com/KlvinLopez/carta/actions/runs/52302345070/job/161752176394) |
<!-- /tabla:arreglo-lentas -->

### Controles de esta corrida

<!-- tabla:arreglo-controles -->
| Trabajo | Android · Chrome | Controles que salieron | Los que no | Vueltas que no valieron | Código |
|---|---|---|---|---|---|
| [android-red-arreglo](https://github.com/KlvinLopez/carta/actions/runs/52302345070/job/161752176379) (parte 2) | 16 · 133.0.6943.137 | 9 de 9 | — | — | `57d4facb` |
| [android-red-arreglo-aviso](https://github.com/KlvinLopez/carta/actions/runs/52302345070/job/161752176394) (parte 2) | 16 · 133.0.6943.137 | 10 de 10 | — | — | `57d4facb` |
| [android-red-arreglo-aviso-base](https://github.com/KlvinLopez/carta/actions/runs/52302345070/job/161752176466) (parte 2) | 16 · 133.0.6943.137 | 10 de 10 | — | — | `57d4facb` |
| [android-red-arreglo-base](https://github.com/KlvinLopez/carta/actions/runs/52302345070/job/161752176477) (parte 2) | 16 · 133.0.6943.137 | 9 de 9 | — | — | `57d4facb` |
| [android-red-arreglo-copia](https://github.com/KlvinLopez/carta/actions/runs/52302345070/job/161752176449) | 16 · 133.0.6943.137 | 10 de 10 | — | — | `57d4facb` |
| [android-red-arreglo-copia-base](https://github.com/KlvinLopez/carta/actions/runs/52302345070/job/161752176401) | 16 · 133.0.6943.137 | 10 de 10 | — | — | `57d4facb` |
<!-- /tabla:arreglo-controles -->

## En corto

Android simulado. Cifras, en las tablas.

- **La petición en camino sólo se queda colgada con la red callada.** Con modo avión, WiFi apagado o de WiFi a datos, Chrome la falla solo o la deja terminar; de datos a WiFi, termina.
- **El caso para el que se hizo el PR 248 (colgada y llega `online`) no salió en las tres peticiones que el guion vigila:** donde hubo `online`, ninguna quedó colgada; donde quedaron colgadas, no hubo aviso. Fuera de esas tres, una petición posterior del menú quedó sin cerrar tras `online` (parte 1).
- **En el tiempo hasta ver el menú, `master` y el PR 248 no se distinguen** (parte 2).
- **`online` puede llegar antes de que falle lo que iba en camino** (WiFi → datos), y entonces `master` no vuelve a pedir al momento. La hora del fallo lleva error (parte 2); lo firme es si se volvió a pedir o no. El PR 248 lo evitaría (leído), pero en las mismas vueltas tuvo su propia espera: el reintento inmediato falló.
- **Aparte del PR 248:** con la red callada (un modelo: el servidor nunca contesta), quien acaba de escanear puede esperar mucho después de que la red vuelve. Con la copia a la vista no llegó ninguna petición más del menú en lo observado, y eso es del montaje (HTTP/1.1: las seis conexiones de Chrome estaban colgadas; en la corrida de T-4.123, una vuelta de `master` con una libre sí llegó). Lo que sí se repite con HTTP/2 es que Chrome retiene unos 20 s otra petición a la misma dirección detrás de la que el service worker no cortó (parte 1).

<!-- tabla:resumen -->
| Caso | Código | Petición sin plazo: contestó / falló / colgada | Menú sin copia: contestó / falló / colgada | Con `offline` u `online` en la página |
|---|---|---|---|---|
| Nada cambia (control) | `master` | 20 / 0 / 0 | 10 / 0 / 0 | 0 de 20 |
| Modo avión 1 s | `master` | 0 / 20 / 0 | 0 / 10 / 0 | 20 de 20 |
| Modo avión 5 s | `master` | 0 / 20 / 0 | 0 / 10 / 0 | 20 de 20 |
| WiFi → datos | `master` | 13 / 7 / 0 | 7 / 3 / 0 | 20 de 20 |
| Datos → WiFi | `master` | 20 / 0 / 0 | 10 / 0 / 0 | 0 de 20 |
| WiFi apagado y encendido, sin datos | `master` | 0 / 20 / 0 | 0 / 10 / 0 | 20 de 20 |
| Red callada 5 s | `master` | 0 / 0 / 20 | 0 / 0 / 10 | 0 de 20 |
| Red callada 20 s | `master` | 0 / 0 / 20 | 0 / 0 / 10 | 0 de 20 |
<!-- /tabla:resumen -->

**Después de la medición:** la sesión maestra B cerró el PR 248 sin fusionarlo (26 de diciembre); los arreglos van en T-4.123, que se comprueba con este guion (`pruebas/telefonos/LEEME.md`).

## Cómo se midió

El guion es `pruebas/telefonos/red.mjs`; los trabajos, `android-red-*` en `matriz.mjs`.

- **La red del teléfono es la del emulador.** Hasta ahora el Android llegaba a Carta por `adb reverse`, que no pasa por su WiFi: apagarlo no cortaba nada. Aquí llega por `10.0.2.2`, que es la máquina vista desde dentro del emulador.
- **Controles, al empezar y al terminar:** no hay ningún `adb reverse`; con el modo avión una petición nueva falla; con sólo datos llega; con sólo WiFi llega. Si al empezar no salen, el guion se detiene.
- **Cada vuelta:** Chrome recién arrancado; se abre la dirección de la mesa; el servidor retiene la petición del menú; 1.5 s después se cambia la red; 2 s después de que vuelve, el servidor contesta. Se mira hasta 30 s desde que volvió. En la red callada el servidor no contesta esa petición: su respuesta se perdió.
- **Junto a la del menú va una petición de control sin plazo propio** (`/health`, retenida igual): la app rinde las suyas a los 15 s (`PLAZO_MS`), así que sólo ésta dice qué hace el navegador por su cuenta.
- **Dos formas:** *sin copia*, quien acaba de escanear (sin worker ni copia del menú); *con worker y copia*, quien ya lo había visto. En la segunda la petición pasa por el service worker, que a los 4 s sirve la copia (red primero), así que se mira además la petición que el worker mandó a la red.
- **Lo que se pide y lo que se tarda no es lo mismo:** el guion pide cortes de 1, 5 o 20 s, pero las órdenes de `adb` tardan; lo que de verdad estuvo sin red está en la columna «Sin red» (en el control no se corta nada: esa cifra es sólo lo que tarda `adb`).
- **Parte 2:** el primer intento no se contesta nunca; la app lo rinde y reintenta sola. Desde ese reintento, cada petición del menú tarda 3 s en contestarse (supuesto), así que cancelar la que iba en camino cuesta lo que cuesta: la nueva empieza de cero. Con el reintento en camino se cambia la red y se cuentan los segundos, desde el cambio, hasta que se lee un platillo en la pantalla.

- **Cuándo no vale una vuelta** (`red-reglas.mjs`): si no pudo haber medido lo que dice (la petición no iba en camino al cambiar la red, la red no se quitó, la «callada» contestó…). Estas reglas se añadieron **después** de las corridas, por la revisión; pasadas por lo guardado:

<!-- tabla:reglas -->
| Vueltas guardadas | Las que hoy se descartarían |
|---|---|
| 240 | 0 |
<!-- /tabla:reglas -->

Para ver que descartan de verdad, el 27 de diciembre se metió en una copia del guion un cambio malo cada vez, en el ensayo. Todos lo dejaron en rojo:

| Cambio malo | Qué lo detecta |
|---|---|
| Parte 2: el menú se contesta sin demora | El reintento no seguía abierto en el servidor al cambiar la red |
| Parte 2: la red «callada» no se calla | El menú se vio antes de que la red volviera |
| Parte 2: la red se cambia tarde | El reintento no seguía abierto |
| Parte 1: el servidor contesta antes del cambio | La petición del menú no iba en camino |
| Parte 1: el modo avión no se pone | La página no recibió `offline` |
| Parte 1: el WiFi no se apaga | La página no recibió `offline` |
| Parte 1: de WiFi a datos no hace nada | La red no volvió (ya se comprobaba) |
| Parte 1: «con copia» sin copia | No hay petición del worker que mirar |
| Parte 1: no se escuchan los avisos de la página | No se leyeron los avisos |
| Parte 1: la red «callada» no se calla | Una petición de la propia máquina, que no debe recibir nada, recibe respuesta |

### Los controles

<!-- tabla:controles -->
| Trabajo | Android · Chrome | Controles que salieron | Los que no | Vueltas que no valieron | Código |
|---|---|---|---|---|---|
| [android-red-avion](https://github.com/KlvinLopez/carta/actions/runs/52018127395/job/160835951505) | 16 · 133.0.6943.137 | 14 de 14 | — | — | `1fc00e03` |
| [android-red-callada](https://github.com/KlvinLopez/carta/actions/runs/52018127395/job/160835951548) | 16 · 133.0.6943.137 | 12 de 12 | — | — | `1fc00e03` |
| [android-red-cambio](https://github.com/KlvinLopez/carta/actions/runs/52018127395/job/160835951583) | 16 · 133.0.6943.137 | 14 de 14 | — | — | `1fc00e03` |
| [android-red-persona](https://github.com/KlvinLopez/carta/actions/runs/52021501422/job/160846806552) (parte 2) | 16 · 133.0.6943.137 | 12 de 12 | — | — | `ac205412` |
| [android-red-persona-248](https://github.com/KlvinLopez/carta/actions/runs/52021501422/job/160846806531) (parte 2) | 16 · 133.0.6943.137 | 12 de 12 | — | — | `ac205412` |
<!-- /tabla:controles -->

## Parte 1 · Qué pasa con la petición

«Contestó», «falló» o «colgada» (nada 30 s después de volver la red). «La rindió la app»: la cortó su plazo de 15 s. Entre paréntesis, la mediana desde que volvió la red (negativa: acabó antes de que volviera). «×10» es «en 10 vueltas».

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
| Caso | Forma | Código | Sin red (mediana) | Red antes → después | Avisos que recibió la página (en cuántas vueltas) | La retenida, en el servidor | Peticiones del menú que llegaron (por vuelta) |
|---|---|---|---|---|---|---|---|
| Nada cambia (control) | Sin copia del menú | `master` | 0.5 s | WIFI → WIFI ×10 | — | se entregó entera ×10 | 1 ×10 |
| Nada cambia (control) | Con worker y copia | `master` | 0.3 s | WIFI → WIFI ×10 | — | se entregó entera ×10 | 1 ×10 |
| Modo avión 1 s | Sin copia del menú | `master` | 3.4 s | WIFI → WIFI ×9 · WIFI → CELLULAR ×1 | connection.change ×10 · offline ×10 · online ×10 | se entregó entera ×10 | 2 ×10 |
| Modo avión 1 s | Con worker y copia | `master` | 3.4 s | WIFI → WIFI ×6 · WIFI → CELLULAR ×4 | connection.change ×10 · offline ×10 · online ×10 | se entregó entera ×10 | 2 ×7 · 1 ×3 |
| Modo avión 5 s | Sin copia del menú | `master` | 6.6 s | WIFI → CELLULAR ×10 | connection.change ×10 · offline ×10 · online ×10 | se entregó entera ×10 | 2 ×10 |
| Modo avión 5 s | Con worker y copia | `master` | 6.5 s | WIFI → CELLULAR ×10 | connection.change ×10 · offline ×10 · online ×10 | se entregó entera ×10 | 2 ×10 |
| WiFi → datos | Sin copia del menú | `master` | 0.4 s | WIFI → CELLULAR ×10 | connection.change ×10 · offline ×10 · online ×10 | se entregó entera ×10 | 2 ×8 · 1 ×2 |
| WiFi → datos | Con worker y copia | `master` | 0.4 s | WIFI → CELLULAR ×10 | connection.change ×10 · offline ×10 · online ×10 | se entregó entera ×10 | 2 ×6 · 1 ×4 |
| Datos → WiFi | Sin copia del menú | `master` | 4.5 s | CELLULAR → WIFI ×10 | connection.change ×10 | se entregó entera ×10 | 1 ×9 · 2 ×1 |
| Datos → WiFi | Con worker y copia | `master` | 4.5 s | CELLULAR → WIFI ×10 | connection.change ×10 | se entregó entera ×10 | 1 ×10 |
| WiFi apagado y encendido, sin datos | Sin copia del menú | `master` | 7.3 s | WIFI → WIFI ×10 | connection.change ×10 · offline ×10 · online ×10 | se entregó entera ×10 | 2 ×10 |
| WiFi apagado y encendido, sin datos | Con worker y copia | `master` | 7.4 s | WIFI → WIFI ×10 | connection.change ×10 · offline ×10 · online ×10 | se entregó entera ×10 | 2 ×10 |
| Red callada 5 s | Sin copia del menú | `master` | 5.0 s | WIFI → WIFI ×10 | connection.change ×1 | se cerró sin entregarse ×10 | 2 ×10 |
| Red callada 5 s | Con worker y copia | `master` | 5.0 s | WIFI → WIFI ×10 | — | seguía abierta ×10 | 1 ×10 |
| Red callada 20 s | Sin copia del menú | `master` | 20.0 s | WIFI → WIFI ×10 | — | se cerró sin entregarse ×10 | 2 ×10 |
| Red callada 20 s | Con worker y copia | `master` | 20.0 s | WIFI → WIFI ×10 | connection.change ×1 | seguía abierta ×10 | 1 ×10 |
<!-- /tabla:parte1vistos -->

Lo de «donde hubo `online`, nada colgado» vale para las tres peticiones que el guion vigila (la primera del menú, la del worker y la de control). Peticiones del menú posteriores que no acabaron en vueltas con `online`:

<!-- tabla:despuesdeonline -->
| Trabajo | Vuelta del `.json` (desde 0) | Caso | Forma |
|---|---|---|---|
| [android-red-avion](https://github.com/KlvinLopez/carta/actions/runs/52018127395/job/160835951505) | 42 | Modo avión 1 s | Con worker y copia |
<!-- /tabla:despuesdeonline -->

### Red callada sin copia: cuánto espera quien acaba de escanear

El teléfono no se entera solo: quien corta es el plazo de la app (`PLAZO_MS`, **leído** en `comensal/entrada/servicio.ts`), y ahí la pantalla dice que no pudo (la pantalla en sí no se anotó). El menú llega con el reintento solo, que sale unos 8 s después (`useReintentoSolo`, **leído**). Esa primera carga y ese reintento son el mismo código en `master` y en el PR 248 (**leído**: el PR 248 cambia qué se hace al volver la red o la pestaña, y aquí no hay ninguna de las dos).

<!-- tabla:calladaespera -->
| Caso | Código | Vueltas | De mandar la petición a que la app la corta: mediana (mín – máx) | De volver la red a que llega el menú: mediana (mín – máx) | Sin menú 30 s después de volver la red |  |
|---|---|---|---|---|---|---|
| Red callada 5 s | `master` | 10 | 15.0 s (14.9 s – 15.0 s) | 16.7 s (14.7 s – 17.3 s) | 0 | [corrida](https://github.com/KlvinLopez/carta/actions/runs/52018127395/job/160835951548) |
| Red callada 20 s | `master` | 10 | 15.0 s (14.8 s – 15.0 s) | 1.8 s (0.2 s – 3.3 s) | 1 | [corrida](https://github.com/KlvinLopez/carta/actions/runs/52018127395/job/160835951548) |
<!-- /tabla:calladaespera -->

### Red callada con la copia a la vista: en esta medición, ninguna petición más del menú llegó al servidor

Cada vez que la página volvió a pedir el menú y dio tiempo a contestarle, recibió la copia; ninguna de esas peticiones llegó al servidor antes de acabar la vuelta, y no se sabe cuánto más habría durado.

<!-- tabla:calladacopia -->
| Caso | Código | Vueltas | Veces que la página volvió a pedir el menú (por vuelta) | Llegaron al servidor, además de la retenida | De la llegada de la retenida a la última de esas peticiones |  |
|---|---|---|---|---|---|---|
| Red callada 5 s | `master` | 10 | 4 | 0 | 36.0 s – 36.0 s | [corrida](https://github.com/KlvinLopez/carta/actions/runs/52018127395/job/160835951548) |
| Red callada 20 s | `master` | 10 | 5 – 6 | 0 | 44.0 s – 52.0 s | [corrida](https://github.com/KlvinLopez/carta/actions/runs/52018127395/job/160835951548) |
<!-- /tabla:calladacopia -->

**Por qué, en este montaje:** con HTTP/1.1 Chrome abre 6 conexiones a la vez al mismo servidor (es el límite de Chrome, no medido aquí), y las seis estaban colgadas: la del menú, la de control y las de abajo. Con HTTP/2 las otras no frenarían al menú. El recuento sale del registro del servidor (`peticiones.txt`).

<!-- tabla:seis -->
| Código | Vueltas con copia | Peticiones más sin contestar (por vuelta) | De qué eran |  |
|---|---|---|---|---|
| `master` | 20 | 4 ×20 | una foto ×71 · `/sw.js` ×9 | [corrida](https://github.com/KlvinLopez/carta/actions/runs/52018127395/job/160835951548) |
<!-- /tabla:seis -->

**Lo que sí se repite con HTTP/2** es la espera detrás de una petición a la misma dirección que el worker no cortó. Lo mide `docs/plan/perf/2026-12-27-peticion-retenida.mjs` (de la sesión maestra B): Chromium de escritorio, un servidor mínimo y un worker de mentira, no Carta ni un teléfono. Que el worker de Carta no corta la suya está **leído** en `frontend/src/sw.ts` y `pwa/rutas.ts`. Su salida, corrido otra vez por mí el 27 de diciembre, tal cual:

<!-- tabla:retenida -->
Chromium 159.0.8154.112. La página pide a los 0, 12, 20, 28, 36, 44 s.

| Protocolo | Caso | Otras colgadas | Llegaron al servidor a los (s) | Canceló la página | Se enteró el worker (`signal`) |
|---|---|---|---|---|---|
| HTTP/1.1 | sin worker | 0 | 0.0 · 12.0 · 20.0 · 28.0 · 36.0 · 44.0 | 1 | — |
| HTTP/1.1 | sin copia, el worker no la corta (hoy) | 0 | 0.0 · 32.0 · 40.0 · 48.0 · 56.0 · 64.0 | 6 | 0 |
| HTTP/1.1 | con copia, el worker no la corta (hoy) | 0 | 0.0 · 32.0 · 40.0 · 48.0 · 56.0 · 64.0 | 0 | 0 |
| HTTP/1.1 | con copia, el worker no la corta (hoy) | 5 | 0.0 | 0 | 0 |
| HTTP/1.1 | con copia, el worker corta la suya a los 12 s | 5 | 0.0 · 12.0 · 20.0 · 28.0 · 36.0 · 44.0 | 0 | 0 |
| HTTP/2 | sin worker | 0 | 0.0 · 12.0 · 20.0 · 28.0 · 36.0 · 44.0 | 1 | — |
| HTTP/2 | sin copia, el worker no la corta (hoy) | 0 | 0.0 · 32.0 · 40.0 · 48.0 · 56.0 · 64.0 | 6 | 0 |
| HTTP/2 | con copia, el worker no la corta (hoy) | 0 | 0.0 · 32.0 · 40.0 · 48.0 · 56.0 · 64.0 | 0 | 0 |
| HTTP/2 | con copia, el worker no la corta (hoy) | 5 | 0.0 · 32.0 · 40.0 · 48.0 · 56.0 · 64.0 | 0 | 0 |
| HTTP/2 | con copia, el worker corta la suya a los 12 s | 5 | 0.0 · 12.0 · 20.0 · 28.0 · 36.0 · 44.0 | 0 | 0 |
<!-- /tabla:retenida -->

## Parte 2 · Cuánto tarda en verse el menú

El primer intento ya falló y el reintento va en camino cuando cambia la red. El tiempo se cuenta desde que la red vuelve; negativo, el menú se vio antes (en *Datos → WiFi* los datos siguen puestos mientras entra el WiFi). La red callada de 20 s no se corrió aquí.

<!-- tabla:parte2 -->
| Caso | Código | Vueltas | De volver la red a ver el menú: mediana | Desde el cambio: mediana | El menú que se vio llegó de | Cada vuelta, de menor a mayor (s) | No se vio en 90 s | Peticiones del menú que llegaron tras el cambio (por vuelta) | Con el worker al mando |  |
|---|---|---|---|---|---|---|---|---|---|---|
| Modo avión 1 s | PR 248 (`d7916217`) | 10 | 2.9 s | 6.30 s | el servidor ×10 | 2.8 · 2.8 · 2.9 · 2.9 · 2.9 · 2.9 · 3.0 · 3.0 · 3.0 · 3.0 | 0 | 1 ×10 | 10 | [corrida](https://github.com/KlvinLopez/carta/actions/runs/52021501422/job/160846806531) |
| Modo avión 1 s | `master` | 10 | 3.0 s | 6.22 s | el servidor ×10 | 2.9 · 2.9 · 2.9 · 2.9 · 3.0 · 3.0 · 3.0 · 3.0 · 3.0 · 3.0 | 0 | 1 ×10 | 10 | [corrida](https://github.com/KlvinLopez/carta/actions/runs/52021501422/job/160846806552) |
| WiFi → datos | PR 248 (`d7916217`) | 10 | 3.0 s | 3.41 s | el servidor ×10 | 2.9 · 2.9 · 2.9 · 2.9 · 3.0 · 3.0 · 3.0 · 3.0 · 16.4 · 19.8 | 0 | 1 ×10 | 10 | [corrida](https://github.com/KlvinLopez/carta/actions/runs/52021501422/job/160846806531) |
| WiFi → datos | `master` | 10 | 3.0 s | 3.31 s | el servidor ×10 | 2.9 · 2.9 · 3.0 · 3.0 · 3.0 · 3.0 · 3.0 · 3.0 · 3.0 · 22.1 | 0 | 1 ×10 | 10 | [corrida](https://github.com/KlvinLopez/carta/actions/runs/52021501422/job/160846806552) |
| Datos → WiFi | PR 248 (`d7916217`) | 10 | -2.6 s | 1.94 s | el servidor ×10 | -3.0 · -2.9 · -2.8 · -2.7 · -2.6 · -2.5 · -2.5 · -2.5 · -2.5 · -2.4 | 0 | 0 ×10 | 10 | [corrida](https://github.com/KlvinLopez/carta/actions/runs/52021501422/job/160846806531) |
| Datos → WiFi | `master` | 10 | -2.2 s | 1.96 s | el servidor ×10 | -2.4 · -2.3 · -2.3 · -2.3 · -2.2 · -2.2 · -2.2 · -2.2 · -2.2 · -2.1 | 0 | 0 ×10 | 10 | [corrida](https://github.com/KlvinLopez/carta/actions/runs/52021501422/job/160846806552) |
| Red callada 5 s | PR 248 (`d7916217`) | 10 | 76.4 s | 81.43 s | la copia ×10 | 68.9 · 69.0 · 71.9 · 73.7 · 76.2 · 76.7 · 77.9 · 78.4 · 78.5 · 81.8 | 0 | 1 ×10 | 10 | [corrida](https://github.com/KlvinLopez/carta/actions/runs/52021501422/job/160846806531) |
| Red callada 5 s | `master` | 10 | 78.6 s | 83.63 s | la copia ×10 | 73.3 · 75.2 · 77.4 · 77.5 · 78.0 · 79.2 · 80.1 · 80.6 · 83.8 · 84.3 | 0 | 1 ×10 | 10 | [corrida](https://github.com/KlvinLopez/carta/actions/runs/52021501422/job/160846806552) |
<!-- /tabla:parte2 -->

- **`master` y el PR 248 no se distinguen en ningún caso** con estas vueltas. En WiFi → datos el PR 248 canceló lo que iba en camino en algunas (en la página, `net::ERR_ABORTED`): no se sabe si esas peticiones habrían contestado, y en ellas el menú no se vio más tarde que en las demás. Llevaban poco en camino (la demora es supuesta): cancelar una que lleve mucho costaría más.
- **Red callada** (sus segundos son de un **modelo**: el servidor nunca contesta lo que iba en camino): ni `online` ni `visibilitychange`, así que el PR 248 hace lo mismo que `master`. El reintento en camino se pierde, y el que sale después espera en Chrome antes de llegar al servidor (tabla de abajo; la causa, en la parte 1). Lo que acaba la espera **no es una respuesta del servidor**: el menú que se ve es la copia que el worker guardó de ese tercer intento (columna «El menú que se vio llegó de»).
- **Datos → WiFi:** que desde que vuelve la red salgan números distintos no es diferencia de versión. Desde el cambio son casi iguales (columna «Desde el cambio»); lo que varía es cuándo se detecta la red.

<!-- tabla:tercero -->
| Código | Vueltas | De salir de la página el tercer intento a llegar al servidor: mediana (mín – máx) |  |
|---|---|---|---|
| PR 248 (`d7916217`) | 10 | 20.5 s (20.5 s – 20.5 s) | [corrida](https://github.com/KlvinLopez/carta/actions/runs/52021501422/job/160846806531) |
| `master` | 10 | 20.5 s (20.5 s – 20.5 s) | [corrida](https://github.com/KlvinLopez/carta/actions/runs/52021501422/job/160846806552) |
<!-- /tabla:tercero -->

### Las vueltas lentas con aviso de la red

Las dos versiones tienen alguna, por caminos distintos (**medido** el orden; el porqué, **leído** en `useReintentoSolo.ts`): en `master`, `online` llega mientras lo de antes sigue en camino y se ignora; en el PR 248, el reintento que sale al oír `online` falla al instante (supuesto: la red aún a medio montar) y ya no hay otro aviso. En las dos queda la espera doblada del reintento solo. La segunda causa también le puede pasar a `master`, que vuelve a pedir al oír `online` cuando no tiene nada en camino (**leído**). Tan pocas vueltas no dan una frecuencia.

<!-- tabla:causas -->
| Causa de la vuelta lenta (WiFi → datos) | PR 248 (`d7916217`) | `master` |
|---|---|---|
| `online` llegó antes de que fallara lo que iba en camino, y se perdió | 0 de 10 | 1 de 10 |
| El reintento que salió al oír `online` falló, y no hubo otro aviso | 2 de 10 | 0 de 10 |
<!-- /tabla:causas -->

### El fallo puede llegar después de `online`

En WiFi → datos, Chrome a veces da por fallida la petición **después** de avisar de que hay red. `master` ignora ese `online` porque todavía tiene algo en camino (**leído**), y espera el retroceso. El PR 248 no lo perdería, porque cancela lo que va en camino (**leído**); en sus vueltas no salió ningún fallo claramente posterior al aviso, así que eso no está medido. El fallo se anota cuando Chrome lo da al depurador, y esa hora lleva error: la petición de control, vista a la vez por el depurador y por la página, se separa hasta lo que dice esta tabla. Con diferencias así no se sabe qué llegó antes; lo que sí se ve bien es si se volvió a pedir al momento o no.

<!-- tabla:testigos -->
| Vueltas con las dos horas | Diferencia: mediana | Diferencia: máxima |
|---|---|---|
| 120 | 9 ms | 35 ms |
<!-- /tabla:testigos -->

<!-- tabla:orden -->
| Caso | Código | Parte | Fallaron | Falló antes de `online`: volvió a pedir al momento | Falló después: volvió a pedir al momento | Cada una de las de después |  |
|---|---|---|---|---|---|---|---|
| Modo avión 1 s | `master` | 1 | 10 | 10 de 10 | — | — | [corrida](https://github.com/KlvinLopez/carta/actions/runs/52018127395/job/160835951505) |
| Modo avión 5 s | `master` | 1 | 10 | 10 de 10 | — | — | [corrida](https://github.com/KlvinLopez/carta/actions/runs/52018127395/job/160835951505) |
| WiFi → datos | `master` | 1 | 3 | 1 de 1 | 0 de 2 | 19 ms: no · 56 ms: no | [corrida](https://github.com/KlvinLopez/carta/actions/runs/52018127395/job/160835951583) |
| WiFi apagado y encendido, sin datos | `master` | 1 | 10 | 10 de 10 | — | — | [corrida](https://github.com/KlvinLopez/carta/actions/runs/52018127395/job/160835951583) |
| Modo avión 1 s | PR 248 (`d7916217`) | 2 | 10 | 10 de 10 | — | — | [corrida](https://github.com/KlvinLopez/carta/actions/runs/52021501422/job/160846806531) |
| Modo avión 1 s | `master` | 2 | 10 | 10 de 10 | — | — | [corrida](https://github.com/KlvinLopez/carta/actions/runs/52021501422/job/160846806552) |
| WiFi → datos | PR 248 (`d7916217`) | 2 | 8 | 6 de 6 | 2 de 2 | 4 ms: sí · 6 ms: sí | [corrida](https://github.com/KlvinLopez/carta/actions/runs/52021501422/job/160846806531) |
| WiFi → datos | `master` | 2 | 6 | 4 de 4 | 1 de 2 | 9 ms: sí · 35 ms: no | [corrida](https://github.com/KlvinLopez/carta/actions/runs/52021501422/job/160846806552) |
<!-- /tabla:orden -->

<!-- tabla:lentas -->
| Caso | Código | Al menú, desde que vuelve la red | `online`, desde el cambio | La que iba en camino, desde el cambio | Las siguientes, desde el cambio |  |
|---|---|---|---|---|---|---|
| WiFi → datos | PR 248 (`d7916217`) | 16.4 s | 325 ms | falló `net::ERR_FAILED` a los 288 ms | sale a los 0.3 s: falló `net::ERR_FAILED` → sale a los 13.7 s: contestó | [corrida](https://github.com/KlvinLopez/carta/actions/runs/52021501422/job/160846806531) |
| WiFi → datos | PR 248 (`d7916217`) | 19.8 s | 295 ms | falló `net::ERR_FAILED` a los 280 ms | sale a los 0.3 s: falló `net::ERR_FAILED` → sale a los 17.2 s: contestó | [corrida](https://github.com/KlvinLopez/carta/actions/runs/52021501422/job/160846806531) |
| WiFi → datos | `master` | 22.1 s | 264 ms | falló `net::ERR_FAILED` a los 299 ms | sale a los 19.3 s: contestó | [corrida](https://github.com/KlvinLopez/carta/actions/runs/52021501422/job/160846806552) |
<!-- /tabla:lentas -->

## Lo que esto no mide

- **El iPhone: no medido.** Al simulador de iOS no se le puede cambiar la red (usa la de la Mac, que no se apaga), así que sólo se podía imitar la red callada; y sin un `online` que simular, esa medida no distingue `master` del PR 248. Nada de lo de arriba se traslada a un iPhone.
- **`v0.2.0`: no medida.** Su pantalla une a la mesa al escanear y pide el menú sólo cuando ya se unió; el servidor de estos guiones pide la llave para unirse, así que no llega a pedirlo (ensayo del 27 de diciembre con `rama=` en `v0.2.0`: ninguna petición del menú). Su forma de reintentar no se comparó.
- **Cambiar de app y volver: no medido.** **Leído** en `compartido/eventos/sondeo.ts`: con la página oculta el reintento solo cancela lo que va en camino, y al mostrarse vuelve a pedir. Eso vale para el reintento, no para la primera carga.
- **Un radio de verdad.** La red del emulador es virtual: no hay antenas, cambio de torre, ni señal débil. El modo avión, el WiFi y los datos son los interruptores de Android de verdad; lo que hay al otro lado, no.
- **La red callada** se hace en el servidor: deja de contestar sin cerrar. No imita las retransmisiones de TCP contra un camino muerto, porque del teléfono al emulador todo sigue llegando.
- **HTTP/1.1 sobre TCP.** Producción va detrás de Cloudflare, con HTTP/2 y HTTP/3; con HTTP/3 (QUIC) una conexión puede sobrevivir a un cambio de red, y varias peticiones comparten una conexión. No se midió.
- **El depurador de Chrome va puesto** (sólo escucha la red). Mantiene vivo el worker, que sin él Android podría dormir.
- **Un solo Android** (la versión de la tabla de controles) y el Chrome que trae esa imagen. Otros fabricantes suspenden la app de otra manera.
