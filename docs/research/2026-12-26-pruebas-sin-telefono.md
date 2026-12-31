# Las pruebas con teléfono, sin un teléfono en la mano

Tarea T-4.100, 26 de diciembre de 2026. Calvin preguntó si lo que hoy pide su teléfono puede hacerse solo. Aquí está lo que se probó, con su corrida y sus capturas, y lo que le queda a él.

## 1. La respuesta

**Casi todo, sí, y gratis.** GitHub presta máquinas en las que caben un iPhone simulado con Safari y un Android simulado con Chrome, los dos de verdad por dentro. Ahí corrió Carta con su menú de prueba, tocando la pantalla como una persona.

- **En el Android simulado:** la mesa completa con dos teléfonos a la vez, la nota, cambiarse de mesa, el teléfono del mesero con su sonido, el bloqueo, el wifi sin internet, la mesa quieta, el panel, la cámara y los avisos.
- **En el iPhone simulado:** la nota, el teclado, el panel, el teléfono del mesero con el bloqueo y el wifi sin internet, la mesa quieta, una mesa completa, cambiarse de mesa, el ícono y el permiso de los avisos.
- **Las pruebas llevan su control:** el mismo recorrido con Carta rota a propósito, que tiene que salir en rojo por lo que se rompió. Al principio cinco controles salían en rojo por otra cosa. Se corrigió, y ahora un control sólo cuenta si cae lo que debe. A dos les falta, las de los íconos del iPhone (§3).
- **De paso encontró fallas que ninguna prueba de las que ya teníamos podía ver** (§2): el teclado que tapaba las seis cifras, el fondo que se movía con una hoja abierta, el menú que quedaba en otro punto después de escribir una nota y la carta que no se volvía a pedir.

**Lo que ninguna máquina de éstas puede:** que suene o reciba un aviso un iPhone, saber si se oye en el ruido del restaurante, el interruptor de silencio, y juzgar si algo se siente bien. Que el iPhone simulado no suena se comprobó con una página que no es de Carta (§2).

<!-- tabla:cifras -->

- **Cuánto tarda una vuelta completa:** cerca de 56 minutos por el reloj, sin que nadie la mire. Son 35 pruebas y 377 minutos de máquina.
- **Cuánto costaría con el repositorio privado (B12):** 16.68 dólares por vuelta. Hoy, nada. Los 12 dólares al mes del plan gratis no alcanzan para una, y de ahí sale también la CI de siempre.
- **La vuelta corta:** todo lo de Android y 4 pruebas de iPhone, 4.53 dólares. Casi todo el costo es de las Mac.

<!-- /tabla:cifras -->

## 2. Lo que encontró

### La nota para la cocina sí se guarda en el iPhone

Era la duda más urgente: escribir una nota y tocar «Confirmar mi orden» sin cerrar el teclado. En Safari de verdad llegó 5 de 5 veces con iOS 26 y 5 de 5 con iOS 18, con el código que estaba en staging (`273e53ab`), y otras 5 de 5 en cada uno con el arreglo de T-4.97 ([la captura](2026-12-26-nota-en-iphone.png)). El control: con un Carta que no guarda la nota, no llega ninguna.

**También corregida con la red lenta.** El caso difícil es tocar «Confirmar mi orden», ver que la nota estaba mal, borrarla y volver a escribirla mientras el primer guardado sigue en camino. Con el código de justo antes del arreglo, el iPhone mandaba la orden sin la nota: 0 de 5, en iOS 18. Con T-4.97 llega la que dice el campo, 10 de 10 en iOS 26 y 10 de 10 en iOS 18, contando también el caso de corregirla antes de confirmar ([corrida](https://github.com/KlvinLopez/carta/actions/runs/51987834201)). La red lenta la pone la prueba: retiene cada guardado entre 7 y 11 segundos.

**No probado:** dictar la nota con la voz. El iPhone simulado no tiene dictado.

### Un aviso al Android dormido espera, y a veces espera mucho

Con el teléfono en uso, recién bloqueado o con Chrome cerrado, el aviso llega en segundos. Con el teléfono dormido, no.

**Medido, sin forzar nada.** El teléfono bloqueado y sin cargador, sin tocarlo 42 minutos, con un aviso cada 2 ([corrida](https://github.com/KlvinLopez/carta/actions/runs/51914406065/job/160506893429)):

- Android entró en su sueño ligero al minuto 5. Desde ahí sólo dejó salir avisos en tres momentos: los minutos 11, 23 y 41.
- Los avisos que esperaban salieron juntos en esos momentos. De 19, 7 llegaron en menos de 4 minutos. El que más esperó, 17.3 minutos.
- El sueño profundo no llegó a entrar en ese rato.

**Medido, forzando el sueño** con una orden de Android: 0 de 5 en el ligero y 0 de 5 en el profundo mientras durmió. Salieron en 2 o 3 segundos al encender la pantalla. En una corrida del 27 de diciembre, en el ligero se coló 1 de 5, a los 59 segundos; no se sabe por qué.

**Con Chrome en «Sin restricciones» de batería llega, y a lo más en 3 minutos.** Medido con el sueño profundo forzado y esperando cada aviso los 4 minutos que vive, el 27 de diciembre. Llegaron los 10:

- En [una corrida](https://github.com/KlvinLopez/carta/actions/runs/52051469999), a los 39, 179, 179, 179 y 179 segundos. Según el registro del teléfono, recibía de Google cada 180 segundos.
- En [la otra](https://github.com/KlvinLopez/carta/actions/runs/52054912374), los cinco en 0.4 segundos. No se sabe por qué ahí no hubo esa espera de 180 segundos.

Antes, la prueba esperaba sólo un minuto y mandaba el siguiente aviso, que sustituye en Google al que no ha salido. Por eso, en cuatro corridas llegaron 13 de 20 y los otros 7 contaron como «no llegó»: quiere decir que la prueba dejó de esperar, no que se perdieran. **Y sin forzar nada, con ese ajuste, llegaron los 19 de 19** en los 42 minutos ([corrida](https://github.com/KlvinLopez/carta/actions/runs/53033884877/job/164216799982), 31 de diciembre). Cada uno llegó en menos de 2 segundos, 15 de ellos con el teléfono ya en su sueño ligero. El profundo tampoco llegó a entrar. Los dos intentos anteriores habían fallado en la preparación, no en la medida.

**Sin explicar: Google da por muerta una suscripción recién hecha.** Al activar los avisos, a veces contesta 410 («ya no existe») a la primera: pasó en 5 de las 13 corridas que llegaron a activar antes de la vuelta final de la v0.3.0. El panel dice «No nos llegó la confirmación. Prueba otra vez.», y en las 4 que lo intentaron de nuevo entró al segundo o al tercer intento. En [una de ellas](https://github.com/KlvinLopez/carta/actions/runs/52051472384) volvió a contestar 410 a los 2 segundos de que el teléfono confirmara, ya con «Activado» en la pantalla: Carta quitó el teléfono de la lista. La persona lo sabe cuando vuelve a su panel, que le dice «Este teléfono ya no recibe avisos.» con «Activar». No se sabe si pasa en un Android de verdad. Para saberlo: al encender los avisos en staging, contar en los registros los 410 («ya_no_existe») que salgan en el primer minuto tras activar un teléfono de verdad.

El ajuste está en **Ajustes → Aplicaciones → Chrome → Batería** ([Google](https://developer.android.com/topic/performance/background-optimization)); cada marca lo nombra a su manera. Gasta algo más de batería. Carta no puede cambiarlo sola: tendría que pedirlo al activar los avisos.

**Leído en el código de Chrome, no medido.** Google entrega el aviso y Chrome lo mete en una tarea de Android que espera a que el teléfono despierte: «Delivery might get delayed by Android if the device is currently in doze mode» ([`ChromeGcmListenerServiceImpl.java`](https://chromium.googlesource.com/chromium/src/+/main/chrome/android/java/src/org/chromium/chrome/browser/services/gcm/ChromeGcmListenerServiceImpl.java)). La corrida lo respalda: Android decía que a esa tarea sólo le faltaba `readyNotDozing`. Carta ya manda el aviso como urgente y con 4 minutos de vida. No alcanza: a esa hora el aviso ya está dentro del teléfono.

**Leído en Google.** El sueño ligero empieza con la pantalla apagada y sin cargador, aunque el teléfono se mueva: también en la bolsa. El profundo pide además que esté quieto ([Android](https://source.android.com/docs/core/power/platform_mgmt)). Conectado al cargador no se duerme.

**En un Samsung o un Xiaomi: no probado.** El teléfono simulado es el Android de Google, sin los cambios de cada marca. Lo que se lee:

- **Samsung** duerme además las apps que no se usan. A los 3 días les restringe el trabajo de fondo. A los 16 las apaga hasta que alguien las abra: «Inactive applications can't perform any activities, including notifications or updates» ([Samsung](https://developer.samsung.com/mobile/app-management.html)). Un mesero que usa Carta en Chrome a diario no llega a eso; un dueño que sólo espera avisos, sí puede. Se evita en **Ajustes → Batería y cuidado del dispositivo → Batería → Límites de uso en segundo plano → Apps que nunca se suspenden** ([Samsung](https://www.samsung.com/us/support/answer/ANS00088422/); los nombres en español son traducción mía).
- **Xiaomi** aprieta más de fábrica: «In default settings, background processing simply does not work right». Se arregla por app, con el inicio automático y la batería en «Sin restricciones» ([dontkillmyapp.com](https://dontkillmyapp.com/xiaomi), una página de desarrolladores, no de Xiaomi; habla de MIUI 10 a 14).

**A qué afecta:**

- **Al paso P22,** que pide que suene «en menos de 4 minutos» tras 30 minutos quieto. Puede pasar o no según en qué minuto caiga.
- **A T-4.61,** que cuenta con estos avisos para la comanda sin atender: con el teléfono en la bolsa, el aviso de los 10 minutos puede salir al 27 (los 10 más los 17.3 que esperó el peor).

### En el iPhone, el teclado tapaba las seis cifras: ya está arreglado

Al tocar «Unirme a la mesa» sale solo el teclado de números. En iOS 26 tapaba la mitad de abajo de las seis casillas y todo el botón «Entrar a la mesa». Quien escribía no veía bien lo que escribía, y para entrar tenía que guardar antes el teclado con la palomita. Medido 5 de 5 veces, y deslizar la hoja no sacaba el botón ([la captura](2026-12-26-teclado-de-las-cifras.png): iOS 26, iOS 18 y Android).

**En iOS 18 tapaba más:** las casillas quedaban casi por completo debajo de la barra con la dirección, 5 de 5. Ahí sí se podía deslizar la hoja, y entonces el botón contestaba al primer toque con el teclado abierto, 5 de 5. **En Android no pasa:** Chrome sube la hoja y el botón contesta al primer toque, 5 de 5.

**El arreglo de T-4.104 pasa en los tres teléfonos** (`36dd0dcb`): las seis cifras enteras, el botón a la vista y la respuesta al primer toque, 5 de 5 en iOS 26, iOS 18 y Android ([la captura](2026-12-26-teclado-arreglado.png)). La causa: Safari sí le dice a la página cuánto queda libre (`visualViewport` termina justo donde empieza lo primero que tapa), pero la hoja se pegaba al fondo de la ventana entera, que no cambia.

### Con una hoja abierta, el pulgar movía el menú de atrás: ya está arreglado

Con «Mi orden» abierta, si el dedo empezaba en la lista, la hoja bajaba bien. Si empezaba en el encabezado o en el espacio de abajo, donde uno pone el pulgar, la hoja no se movía y se iba el menú de atrás. Pasó 5 de 5 en los dos sitios, en iOS 26 y en iOS 18. Por eso, en dos corridas, el guion no alcanzó «Confirmar mi orden» o «Cerrar mi cuenta».

**La causa era una línea.** `base.css` pone `overflow-x: clip` en `html`. Con eso, el navegador ya no aplica a la ventana el `overflow: hidden` que la hoja ponía en el cuerpo, y nada detenía el fondo. En Chromium pasa igual. El control es una página que no es de Carta, con la misma hoja y sin esa regla: ahí el fondo se queda quieto, en iOS 26 y en iOS 18. Con la regla puesta, en la misma página, el fondo se mueve 3 de 3 desde cada sitio que no es la lista ([corrida](https://github.com/KlvinLopez/carta/actions/runs/51985854657/job/160732934582)).

**El arreglo** es poner `html` sin desborde mientras la hoja está abierta. Lo hizo T-4.107, que ya está en `master` (PR 246). Con ese código el fondo no se mueve desde ninguno de los 15 sitios, 5 de 5 en cada uno, en iOS 26 y en iOS 18. Se midió dos veces: [al construirlo](https://github.com/KlvinLopez/carta/actions/runs/51993136004) y [con su segunda parte](https://github.com/KlvinLopez/carta/actions/runs/52002031184), donde el guion entero pasa. También se midió que se puede ampliar con dos dedos, que «Máximo 140 letras: sobran 27.» se ve mientras se escribe y que el teclado de las seis cifras sigue bien. Falta que la hoja baje cuando el dedo empieza en el espacio de abajo: eso es de T-4.92, después de la v0.3.0. Las pruebas que había miraban que el estilo estuviera puesto, no que detuviera algo.

### Tras escribir una nota, el menú no quedaba donde estaba: ya está arreglado

Quien tocaba la nota para la cocina, guardaba el teclado y cerraba «Mi orden» encontraba el menú más abajo de donde lo dejó: 222 puntos en iOS 26 y 200 en iOS 18, como un cuarto de pantalla. 5 de 5 en los dos ([corrida](https://github.com/KlvinLopez/carta/actions/runs/51996391994)). No se perdía nada de la orden; había que volver a buscar en el menú dónde iba uno.

**La causa:** al abrir el teclado, iOS mueve la página él solo para enseñar el campo, y nadie la regresaba. En Chromium no se ve, porque ahí la página no se mueve.

**Lo arregló la segunda parte de T-4.107** (`18935b51`), que ya está en `master` (PR 249): la hoja recuerda dónde estaba la página al abrirse y la regresa ahí al cerrarse. Medido en iOS 26 y en iOS 18, en dos corridas ([una](https://github.com/KlvinLopez/carta/actions/runs/52001343610), [otra](https://github.com/KlvinLopez/carta/actions/runs/52002031184)): el menú vuelve a su sitio 10 de 10 en cada iPhone si antes se guarda el teclado, y 10 de 10 si se cierra con él todavía abierto. También se siguió el menú cuadro por cuadro: cuando el teclado termina de bajar, ya no se mueve de ahí. El mismo guion con la versión de antes, en iOS 18, sale en rojo: 0 de 5 en los dos casos. En iOS 26 ese control se detuvo antes de medir; el del teclado guardado ya se había visto en rojo, y el del teclado abierto no tiene «antes». Cerrar «Filtros» y volver de un platillo siguen dejando el menú donde estaba.

### Quien ya estaba sentado podía quedarse en «Sin conexión»: ya está arreglado

Si la carta no llegaba la única vez que se pedía, la pantalla decía «lo intentamos de nuevo en cuanto vuelva», pero no lo intentaba sola: esperaba a que el teléfono anunciara que volvió la red, y un corte breve no lo anuncia. Mientras, lo demás ya contestaba. Se salía con el botón «Reintentar». Visto una vez, en una máquina ahogada; la causa está leída en el código (`useControladorMenu.ts`). Lo arregló T-4.105, que ya está en `master`: ahora se vuelve a pedir sola.

### El iPhone simulado no recibe avisos, y no es por Carta

El iPhone pide su dirección de avisos y Apple se la niega. Su registro lo dice: «Could not get certificate from simulator […] "Client is not supported."». Apple sólo da esos avisos a un simulador que corre en una Mac de verdad ([Xcode 14](https://developer.apple.com/documentation/xcode-release-notes/xcode-14-release-notes)), y las de GitHub son virtuales. **Recibir un aviso en un iPhone sólo se prueba con uno de verdad.**

### El iPhone simulado no saca sonido

«Suena» salía en rojo en el iPhone. Antes de culpar a Carta se comprobó el camino: la Mac graba bien un sonido suyo, pero una página cualquiera, que no es de Carta y toca los mismos dos tonos, tampoco se oye ([corrida](https://github.com/KlvinLopez/carta/actions/runs/51981827521/job/160720130003)). **El sonido en un iPhone sólo se prueba con uno de verdad.** En Android sí se graba, y suena.

### La primera vez, el lector de QR del Android tarda

Chrome usa un lector que Google baja a cada teléfono cuando lo necesita. En el teléfono recién estrenado tardó cerca de dos minutos en estar. Después lee en menos de dos segundos. Mientras tanto se puede escribir el código.

## 3. Qué corre solo

El flujo «Teléfonos simulados» ([`.github/workflows/telefonos.yml`](../../.github/workflows/telefonos.yml)) corre con un push a una rama que empiece por `agente/telefonos-`, o a mano desde GitHub. Levanta Carta dentro de la misma máquina, con la semilla. Nunca toca staging, no lee ningún secreto y todo lo que sale en sus registros es de mentira. El disparo por rama funciona: la vuelta completa de antes de la v0.3.0 arrancó sola al empujar la rama, sin ningún commit. Cómo se usa: [`pruebas/telefonos/LEEME.md`](../../pruebas/telefonos/LEEME.md).

Se probó el código que estaba en `master` ese día: `273e53ab`, desde las 17:05 UTC `7a342b56` y desde las 18:27 `ad02ecca`. Los arreglos, en la versión que se fusionó: la nota en `103c341c` (T-4.97) y el teclado en `36dd0dcb` (T-4.104). La vuelta de antes de la v0.3.0 probó `59a65232`, y sus repeticiones, `master` con T-4.121 (`6f566c49`). La vuelta final de la v0.3.0, del 31 de diciembre, probó `21223605`.

Las tablas de esta sección las escribe [`juntar.mjs`](../../pruebas/telefonos/juntar.mjs) desde los resultados de cada corrida; los datos están en [el `.json` de al lado](2026-12-26-pruebas-sin-telefono.json). Cada nombre lleva a su corrida. Las capturas se borran a los 14 días.

### Lo que comprobó

<!-- tabla:medido -->

| Prueba | Qué comprobó | ¿Bien? | Lo que midió |
|---|---|---|---|
| [iPhone · el teclado y las seis cifras](https://github.com/KlvinLopez/carta/actions/runs/53033570343/job/164216069506) | «Unirme a la mesa» abre la hoja al primer toque | Sí | 5 de 5 |
|  | con el teclado abierto se ven enteras las seis cifras | Sí | 5 de 5 |
|  | y «Entrar a la mesa» | Sí | 5 de 5 |
|  | que contesta al primer toque, sin deslizar ni guardar el teclado | Sí | 5 de 5 |
| [iPhone · el teclado y las seis cifras, con el arreglo de T-4.104](https://github.com/KlvinLopez/carta/actions/runs/51984457164/job/160728489993) | con el teclado abierto se ven enteras las seis cifras | Sí | 5 de 5 |
|  | y «Entrar a la mesa» | Sí | 5 de 5 |
|  | que contesta al primer toque, sin deslizar ni guardar el teclado | Sí | 5 de 5 |
| [iPhone · el teclado y las seis cifras, con el arreglo de T-4.104, en iOS 18](https://github.com/KlvinLopez/carta/actions/runs/51984457164/job/160728490265) | con el teclado abierto se ven enteras las seis cifras | Sí | 5 de 5 |
|  | y «Entrar a la mesa» | Sí | 5 de 5 |
|  | que contesta al primer toque, sin deslizar ni guardar el teclado | Sí | 5 de 5 |
| [iPhone · el teclado y las seis cifras, con el arreglo de T-4.107](https://github.com/KlvinLopez/carta/actions/runs/51993136004/job/160756078908) | con el teclado abierto se ven enteras las seis cifras | Sí | 5 de 5 |
|  | y «Entrar a la mesa» | Sí | 5 de 5 |
|  | que contesta al primer toque, sin deslizar ni guardar el teclado | Sí | 5 de 5 |
| [iPhone · el teclado y las seis cifras, con el arreglo de T-4.107, en iOS 18](https://github.com/KlvinLopez/carta/actions/runs/51993136004/job/160756078879) | con el teclado abierto se ven enteras las seis cifras | Sí | 5 de 5 |
|  | y «Entrar a la mesa» | Sí | 5 de 5 |
|  | que contesta al primer toque, sin deslizar ni guardar el teclado | Sí | 5 de 5 |
| [iPhone · el teclado y las seis cifras, en iOS 18](https://github.com/KlvinLopez/carta/actions/runs/53033570343/job/164216069592) | «Unirme a la mesa» abre la hoja al primer toque | Sí | 5 de 5 |
|  | con el teclado abierto se ven enteras las seis cifras | Sí | 5 de 5 |
|  | y «Entrar a la mesa» | Sí | 5 de 5 |
|  | que contesta al primer toque, sin deslizar ni guardar el teclado | Sí | 5 de 5 |
| [iPhone · la nota](https://github.com/KlvinLopez/carta/actions/runs/53033570343/job/164216069574) | cerrando antes el teclado (control), la nota llega | Sí | 5 de 5 |
|  | sin cerrar el teclado, la nota llega | Sí | 5 de 5 |
| [iPhone · la nota, con el arreglo de T-4.97](https://github.com/KlvinLopez/carta/actions/runs/51980743423/job/160716726967) | cerrando antes el teclado (control), la nota llega | Sí | 5 de 5 |
|  | sin cerrar el teclado, la nota llega | Sí | 5 de 5 |
| [iPhone · la nota, con el arreglo de T-4.97, en iOS 18](https://github.com/KlvinLopez/carta/actions/runs/51980743423/job/160716727042) | cerrando antes el teclado (control), la nota llega | Sí | 5 de 5 |
|  | sin cerrar el teclado, la nota llega | Sí | 5 de 5 |
| [iPhone · la nota corregida con la red lenta, con el arreglo de T-4.97](https://github.com/KlvinLopez/carta/actions/runs/51987834201/job/160739352893) | con la red lenta, escrita, borrada y vuelta a escribir antes de confirmar: llega la del campo | Sí | 5 de 5 |
|  | con la red lenta, corregida después de tocar «Confirmar»: llega la del campo | Sí | 5 de 5 |
| [iPhone · la nota corregida con la red lenta, con el arreglo de T-4.97, en iOS 18](https://github.com/KlvinLopez/carta/actions/runs/51987834201/job/160739352876) | con la red lenta, escrita, borrada y vuelta a escribir antes de confirmar: llega la del campo | Sí | 5 de 5 |
|  | con la red lenta, corregida después de tocar «Confirmar»: llega la del campo | Sí | 5 de 5 |
| [iPhone · la nota, en iOS 18](https://github.com/KlvinLopez/carta/actions/runs/53033570343/job/164216069446) | cerrando antes el teclado (control), la nota llega | Sí | 5 de 5 |
|  | sin cerrar el teclado, la nota llega | Sí | 5 de 5 |
| [iPhone · deslizar una hoja abierta](https://github.com/KlvinLopez/carta/actions/runs/53033570343/job/164216069543) | las otras 29 | Sí | la lista de cada una, en el `.json` |
| [iPhone · escribir una nota y cerrar la hoja: dónde queda el menú](https://github.com/KlvinLopez/carta/actions/runs/51996391994/job/160766518713) | tras escribir una nota y cerrar la hoja, el menú sigue donde estaba | **No** | 0 de 5 (quedó en 522, 522, 522, 522, 522 y estaba en 300) |
| [iPhone · escribir una nota y cerrar la hoja: dónde queda el menú, en iOS 18](https://github.com/KlvinLopez/carta/actions/runs/51996391994/job/160766518722) | tras escribir una nota y cerrar la hoja, el menú sigue donde estaba | **No** | 0 de 5 (quedó en 500, 500, 500, 500, 500 y estaba en 300) |
| [iPhone · escribir una nota y cerrar la hoja: dónde queda el menú, con el arreglo de T-4.107](https://github.com/KlvinLopez/carta/actions/runs/51996391994/job/160766518742) | tras escribir una nota y cerrar la hoja, el menú sigue donde estaba | **No** | 0 de 5 (quedó en 522, 522, 522, 522, 522 y estaba en 300) |
| [iPhone · escribir una nota y cerrar la hoja: dónde queda el menú, con el arreglo de T-4.107, en iOS 18](https://github.com/KlvinLopez/carta/actions/runs/51996391994/job/160766518733) | tras escribir una nota y cerrar la hoja, el menú sigue donde estaba | **No** | 0 de 5 (quedó en 500, 500, 500, 500, 500 y estaba en 300) |
| [iPhone · deslizar una hoja abierta, con html también sin desborde](https://github.com/KlvinLopez/carta/actions/runs/51985854657/job/160732934551) | las otras 20 | Sí | la lista de cada una, en el `.json` |
| [iPhone · deslizar una hoja abierta, con html también sin desborde, en iOS 18](https://github.com/KlvinLopez/carta/actions/runs/51985854657/job/160732934533) | el guion llegó al final | **No** | No apareció en la pantalla: el botón que guarda el teclado |
|  | las otras 16 | Sí | la lista de cada una, en el `.json` |
| [iPhone · deslizar una hoja abierta, con la segunda parte de T-4.107](https://github.com/KlvinLopez/carta/actions/runs/52002031184/job/160784682863) | las otras 28 | Sí | la lista de cada una, en el `.json` |
| [iPhone · deslizar una hoja abierta, con la segunda parte de T-4.107, en iOS 18](https://github.com/KlvinLopez/carta/actions/runs/52002031184/job/160784682813) | las otras 28 | Sí | la lista de cada una, en el `.json` |
| [iPhone · deslizar una hoja que no es de Carta, con el fondo detenido de seis maneras](https://github.com/KlvinLopez/carta/actions/runs/51985854657/job/160732934642) | como Carta (el cuerpo sin desborde, con el recorte en html) · la lista: la hoja sí | **No** | 2 de 3 |
|  | como Carta (el cuerpo sin desborde, con el recorte en html) · el encabezado: lo de atrás no se mueve | **No** | 0 de 3 (se movió 97, 100, 100) |
|  | como Carta (el cuerpo sin desborde, con el recorte en html) · el espacio de abajo: lo de atrás no se mueve | **No** | 0 de 3 (se movió 332, 198, 204) |
|  | como Carta (el cuerpo sin desborde, con el recorte en html) · el fondo oscuro: lo de atrás no se mueve | **No** | 0 de 3 (se movió -175, -185, -185) |
|  | las otras 32 | Sí | la lista de cada una, en el `.json` |
| [iPhone · deslizar una hoja que no es de Carta, en iOS 18](https://github.com/KlvinLopez/carta/actions/runs/51985854657/job/160732934582) | como Carta (el cuerpo sin desborde, con el recorte en html) · el encabezado: lo de atrás no se mueve | **No** | 0 de 3 (se movió 92, 92, 92) |
|  | como Carta (el cuerpo sin desborde, con el recorte en html) · el espacio de abajo: lo de atrás no se mueve | **No** | 0 de 3 (se movió 198, 350, 198) |
|  | como Carta (el cuerpo sin desborde, con el recorte en html) · el fondo oscuro: lo de atrás no se mueve | **No** | 0 de 3 (se movió -180, -180, -180) |
|  | las otras 33 | Sí | la lista de cada una, en el `.json` |
| [iPhone · deslizar una hoja abierta, con el arreglo de T-4.107](https://github.com/KlvinLopez/carta/actions/runs/51993136004/job/160756078923) | el guion llegó al final | **No** | No apareció en la pantalla: type IN {"XCUIElementTypeButton", "XCUIElementTypeLink", "XCUIElementTypeSwitch"} AND label == "Cerrar" |
|  | las otras 20 | Sí | la lista de cada una, en el `.json` |
| [iPhone · deslizar una hoja abierta, con el arreglo de T-4.107, en iOS 18](https://github.com/KlvinLopez/carta/actions/runs/51993136004/job/160756078915) | al cerrar una hoja, la página sigue donde estaba | **No** | 75 de 80 (la lista, con el teclado abierto) |
|  | las otras 23 | Sí | la lista de cada una, en el `.json` |
| [iPhone · una hoja corta, la nota que no cabe y ampliar, con el arreglo de T-4.107](https://github.com/KlvinLopez/carta/actions/runs/51996630663/job/160767215671) | una hoja sin nada que desplazar: lo de atrás no se mueve | Sí | 5 de 5 |
|  | al cerrar una hoja, la página sigue donde estaba | Sí | 5 de 5 |
|  | con el teclado abierto, el aviso de las letras que sobran se ve al escribir | Sí | «Máximo 140 letras: sobran 27.» con 167 letras, de 405 a 453; lo que tapa empieza en 466 |
|  | con una hoja abierta se puede ampliar con dos dedos | Sí | de 1 a 2.58 |
| [iPhone · deslizar una hoja abierta, con el arreglo de T-4.104](https://github.com/KlvinLopez/carta/actions/runs/51984590685/job/160728932394) | el asa: lo de atrás no se mueve | **No** | 0 de 5 (se movió 73, 73, 73, 73, 73) |
|  | el encabezado: lo de atrás no se mueve | **No** | 0 de 5 (se movió 99, 99, 99, 99, 99) |
|  | el espacio de abajo de la hoja: lo de atrás no se mueve | **No** | 0 de 5 (se movió 357, 341, 198, 198, 198) |
|  | el fondo oscuro: lo de atrás no se mueve | **No** | 0 de 5 (se movió 45, 48, 45, 48, 45) |
|  | la lista, justo después de uno en el espacio de abajo: la hoja sí | **No** | 0 de 5 |
|  | la cuenta, su encabezado: lo de atrás no se mueve | **No** | 0 de 5 (se movió 99, 99, 99, 99, 99) |
|  | la cuenta, el espacio de abajo: lo de atrás no se mueve | **No** | 0 de 5 (se movió 204, 204, 198, 204, 198) |
|  | las otras 13 | Sí | la lista de cada una, en el `.json` |
| [iPhone · escribir y cerrar la hoja, con la segunda parte de T-4.107](https://github.com/KlvinLopez/carta/actions/runs/52001343610/job/160782458306) | tras escribir una nota y cerrar la hoja, el menú sigue donde estaba | Sí | 5 de 5 (quedó en 300, 300, 300, 300, 300 y estaba en 300) |
|  | al cerrar la hoja con el teclado todavía abierto, el menú sigue donde estaba | Sí | 5 de 5 (quedó en 300, 300, 300, 300, 300 y estaba en 300) |
|  | cerrar «Filtros» sin cambiar nada deja el menú donde estaba | Sí | 3 de 3 (120 → 120, 120 → 120, 120 → 120) |
|  | al volver de un platillo, el menú sigue donde estaba | Sí | 3 de 3 (900 → 900, 900 → 900, 900 → 900) |
| [iPhone · escribir y cerrar la hoja, con la segunda parte de T-4.107, en iOS 18](https://github.com/KlvinLopez/carta/actions/runs/52001343610/job/160782458251) | tras escribir una nota y cerrar la hoja, el menú sigue donde estaba | Sí | 5 de 5 (quedó en 300, 300, 300, 300, 300 y estaba en 300) |
|  | al cerrar la hoja con el teclado todavía abierto, el menú sigue donde estaba | Sí | 5 de 5 (quedó en 300, 300, 300, 300, 300 y estaba en 300) |
|  | cerrar «Filtros» sin cambiar nada deja el menú donde estaba | Sí | 3 de 3 (120 → 120, 120 → 120, 120 → 120) |
|  | al volver de un platillo, el menú sigue donde estaba | Sí | 3 de 3 (900 → 900, 900 → 900, 900 → 900) |
| [iPhone · deslizar una hoja abierta, en iOS 18](https://github.com/KlvinLopez/carta/actions/runs/53033570343/job/164216069529) | las otras 29 | Sí | la lista de cada una, en el `.json` |
| [iPhone · el toque en «Unirme a la mesa», veinte veces](https://github.com/KlvinLopez/carta/actions/runs/52020426013/job/160843586583) | al unirse a los 3 s de pedida la página, cuenta el primer toque | Sí | 10 de 10 |
|  | al unirse a los 10 s de pedida la página, cuenta el primer toque | Sí | 10 de 10 |
|  | cada `click` que llega a la página saca su petición | Sí | 20 de 20 |
| [iPhone · el toque en «Unirme a la mesa», veinte veces, en iOS 18](https://github.com/KlvinLopez/carta/actions/runs/52020426013/job/160843586566) | al unirse a los 3 s de pedida la página, cuenta el primer toque | Sí | 10 de 10 |
|  | al unirse a los 10 s de pedida la página, cuenta el primer toque | **No** | 9 de 10 |
|  | cada `click` que llega a la página saca su petición | **No** | 19 de 20 |
| [iPhone · control: veinte toques en una página que no es de Carta, en iOS 18](https://github.com/KlvinLopez/carta/actions/runs/52023667276/job/160853928142) | al unirse a los 3 s de pedida la página, cuenta el primer toque | Sí | 10 de 10 |
|  | al unirse a los 10 s de pedida la página, cuenta el primer toque | Sí | 10 de 10 |
| [iPhone · el toque cuando el servidor está por cerrar la conexión](https://github.com/KlvinLopez/carta/actions/runs/52025107227/job/160858465848) | con la conexión 5.5 s sin uso, el toque entra | Sí | 10 de 10 (sin uso de 5.18 a 6.36 s) |
|  | con la conexión 6 s sin uso, el toque entra | **No** | 7 de 10 (sin uso de 5.74 a 11.12 s) |
|  | con la conexión 6.5 s sin uso, el toque entra | Sí | 10 de 10 (sin uso de 1.66 a 6.79 s) |
|  | el toque que no entra dice «Sin conexión» | Sí | 3 de 3 |
|  | y el segundo toque entra | Sí | 3 de 3 |
| [iPhone · el toque cuando el servidor está por cerrar la conexión, en iOS 18](https://github.com/KlvinLopez/carta/actions/runs/52025107227/job/160858465900) | con la conexión 5.5 s sin uso, el toque entra | Sí | 10 de 10 (sin uso de 5.34 a 5.61 s) |
|  | con la conexión 6 s sin uso, el toque entra | **No** | 9 de 10 (sin uso de 5.87 a 6.16 s) |
|  | con la conexión 6.5 s sin uso, el toque entra | Sí | 10 de 10 (sin uso de 6.26 a 6.73 s) |
|  | el toque que no entra dice «Sin conexión» | Sí | 1 de 1 |
|  | y el segundo toque entra | Sí | 1 de 1 |
| [iPhone · lo mismo, sin cortar la conexión en 400 s](https://github.com/KlvinLopez/carta/actions/runs/52025107227/job/160858465882) | con la conexión 5.5 s sin uso, el toque entra | Sí | 10 de 10 (sin uso de 5.18 a 6.12 s) |
|  | con la conexión 6 s sin uso, el toque entra | Sí | 10 de 10 (sin uso de 5.29 a 12.18 s) |
|  | con la conexión 6.5 s sin uso, el toque entra | Sí | 10 de 10 (sin uso de 0.65 a 6.54 s) |
| [iPhone · lo mismo, sin cortar la conexión en 400 s, en iOS 18](https://github.com/KlvinLopez/carta/actions/runs/52025107227/job/160858465877) | con la conexión 5.5 s sin uso, el toque entra | Sí | 10 de 10 (sin uso de 4.93 a 6.00 s) |
|  | con la conexión 6 s sin uso, el toque entra | Sí | 10 de 10 (sin uso de 5.76 a 6.23 s) |
|  | con la conexión 6.5 s sin uso, el toque entra | Sí | 10 de 10 (sin uso de 6.20 a 6.78 s) |
| [iPhone · el «Unirme a la mesa» de la barra del menú, 25 veces](https://github.com/KlvinLopez/carta/actions/runs/52028740834/job/160869993796) | «Unirme a la mesa», en la barra del menú, abre la hoja al primer toque | **No** | 24 de 25 |
| [iPhone · el «Unirme a la mesa» de la barra del menú, 25 veces, en iOS 18](https://github.com/KlvinLopez/carta/actions/runs/52028740834/job/160869993810) | «Unirme a la mesa», en la barra del menú, abre la hoja al primer toque | **No** | 24 de 25 |
| [iPhone · «Pedir otra vez» con la hoja abierta, 26 veces](https://github.com/KlvinLopez/carta/actions/runs/52028740834/job/160869993864) | al tocar «Pedir otra vez», cuenta el primer toque | Sí | 26 de 26 |
|  | cerrando antes el teclado (control), la nota llega | Sí | 13 de 13 |
|  | sin cerrar el teclado, la nota llega | Sí | 13 de 13 |
| [iPhone · «Pedir otra vez» con la hoja abierta, 26 veces, en iOS 18](https://github.com/KlvinLopez/carta/actions/runs/52028740834/job/160869993878) | al tocar «Pedir otra vez», cuenta el primer toque | Sí | 26 de 26 |
|  | cerrando antes el teclado (control), la nota llega | Sí | 13 de 13 |
|  | sin cerrar el teclado, la nota llega | Sí | 13 de 13 |
| [iPhone · por qué se cancela un toque, cuatro páginas](https://github.com/KlvinLopez/carta/actions/runs/52035384086/job/160891735105) | A, el menú de Carta, como está: todos los toques cuentan | Sí | 0 cancelados de 49 (página de 2.0 a 3.9 s, mediana 2.8); no cuentan: 1 antes de tiempo |
|  | B, una página ajena con un botón: todos los toques cuentan | **No** | 1 cancelados de 50 (página de 1.8 a 3.7 s, mediana 2.6) |
|  | C, una página ajena larga, con barra fija y carrusel: todos los toques cuentan | Sí | 0 cancelados de 50 (página de 1.3 a 3.5 s, mediana 2.6) |
|  | D, el menú de Carta sin carrusel que deslice: todos los toques cuentan | Sí | 0 cancelados de 49 (página de 2.0 a 3.9 s, mediana 2.8); no cuentan: 1 antes de tiempo |
| [iPhone · por qué se cancela un toque, cuatro páginas, en iOS 18](https://github.com/KlvinLopez/carta/actions/runs/52035384086/job/160891735080) | A, el menú de Carta, como está: todos los toques cuentan | Sí | 0 cancelados de 49 (página de 1.6 a 3.9 s, mediana 2.8); no cuentan: 1 antes de tiempo |
|  | B, una página ajena con un botón: todos los toques cuentan | Sí | 0 cancelados de 50 (página de 1.1 a 3.5 s, mediana 2.6) |
|  | C, una página ajena larga, con barra fija y carrusel: todos los toques cuentan | Sí | 0 cancelados de 50 (página de 1.1 a 3.5 s, mediana 2.7) |
|  | D, el menú de Carta sin carrusel que deslice: todos los toques cuentan | Sí | 0 cancelados de 49 (página de 1.9 a 4.4 s, mediana 2.7); no cuentan: 1 antes de tiempo |
| [iPhone · el ícono del personal y «Usar este teléfono»](https://github.com/KlvinLopez/carta/actions/runs/53033570343/job/164216069560) | sin autorizar se ve un código con su QR y ningún nombre | Sí | — |
|  | en 10 segundos o menos | Sí | 3474 ms |
|  | el ícono abre la entrada del personal | **No** | otra cosa: C Carta Escanea el QR de tu mesa para ver el menú y pedir con quienes te acompañan. Sin cuentas, sin instalar nada. |
|  | dado de baja con la sesión abierta, vuelve solo a la pantalla del código | Sí | 119 ms |
|  | «Usar este teléfono» lleva a los nombres sin escribir ningún código | Sí | — |
| [iPhone · una mesa, y el mesero en un navegador](https://github.com/KlvinLopez/carta/actions/runs/53033570343/job/164216069618) | las tres cuentas quedaron pagadas y la mesa, libre | Sí | — |
|  | lo que agrega otro se ve en 1 segundo o menos | Sí | 0.58 s · 0.10 s · 0.11 s · 0.08 s · 0.10 s |
|  | el mesero ve la comanda en 1 segundo o menos | Sí | 0.57 s · 0.21 s · 0.30 s · 0.57 s · 0.29 s |
|  | el comensal ve que su ronda está en cocina en 1 segundo o menos | Sí | 0.79 s · 0.10 s · 0.05 s · 0.09 s · 0.14 s |
|  | la tarjeta de la mesa dijo cada fase | Sí | Ordenando · 1 de 3 listos: 0 ms · Pagando: 49 ms · Por limpiar: 8 ms · Libre: 0 ms |
| [iPhone · el panel del dueño](https://github.com/KlvinLopez/carta/actions/runs/53033570343/job/164216069591) | la dirección de antes lleva al panel en la suya | Sí | https://panel.carta.test:8443/admin/acceso |
|  | y dice que tu panel estrena dirección | Sí | — |
|  | entró a su menú con el enlace del correo | Sí | — |
|  | el panel dice que se copió | Sí | — |
|  | lo copiado es la dirección de la carta | Sí | https://carta.test:8443/staff/la-ceiba |
|  | Safari dice que no lee códigos con la cámara | Sí | — |
|  | y no ofrece un botón que no serviría | Sí | — |
|  | el código se escribe con el teclado | Sí | — |
|  | la comanda aparece sola en Pedidos en 1 segundo o menos | Sí | 0.14 s · 0.10 s · 0.55 s · 0.09 s · 0.04 s |
| [iPhone · cambiarse de mesa](https://github.com/KlvinLopez/carta/actions/runs/53033570343/job/164216069582) | dice en qué mesa estás y ofrece quedarte | Sí | sentado en la 1 |
|  | «Cambiarme a esta mesa» lo cambió 5 de 5 veces | Sí | 5 de 5; ahora está en la 6 |
|  | con algo pedido no ofrece cambiarse, dice por qué y te deja donde estabas | Sí | sentado en la 6 |
|  | «Seguir en la mesa» lo regresa a la suya | Sí | — |
| [iPhone · el teléfono del mesero](https://github.com/KlvinLopez/carta/actions/runs/53033570343/job/164216069712) | sin autorizar se ve un código y ningún nombre | Sí | — |
|  | la comanda se ve en 1 segundo o menos | Sí | 0.27 s · 0.22 s · 0.35 s · 0.55 s · 0.34 s |
|  | tras el bloqueo (20, 20, 20, 20, 300 s) está al día en 3 segundos o menos | Sí | 0.00 s · 0.00 s · 0.00 s · 0.00 s · 0.00 s |
|  | dice «Sin conexión. Reintentando…» en un minuto o menos | Sí | 53.98 s · 18.61 s · 18.79 s |
|  | al volver, la comanda aparece sola en unos 10 segundos | Sí | 5.76 s · 5.88 s · 5.91 s |
|  | dado de baja, vuelve solo a la pantalla del código | Sí | 3.61 s · 0.12 s · 0.05 s · 0.17 s · 0.08 s |
|  | aprobado, pasa solo a los nombres en 10 segundos o menos | Sí | 4.12 s · 4.56 s · 4.62 s · 4.69 s · 4.67 s · 4.63 s |
|  | y suena una sola vez, en 1 segundo o menos | No probado | este iPhone simulado no saca ningún sonido, tampoco el de una página cualquiera |
|  | y suena al volver | No probado | este iPhone simulado no saca ningún sonido, tampoco el de una página cualquiera |
| [iPhone · una mesa sin movimiento](https://github.com/KlvinLopez/carta/actions/runs/53033570343/job/164216069664) | sin autorizar se ve un código y ningún nombre | Sí | — |
|  | la mesa quieta sale arriba entre los 3 minutos y los 3 y medio | Sí | 3:26 |
|  | «Todo bien» quita la fila | Sí | — |
|  | si llegó a los 3 minutos con el teléfono bloqueado, al desbloquear la fila se ve | Sí | 2.1 s |
|  | aprobado, pasa solo a los nombres en 10 segundos o menos | Sí | 3.38 s |
|  | la mesa quieta suena una sola vez | No probado | este iPhone simulado no saca ningún sonido, tampoco el de una página cualquiera |
|  | y no suena | No probado | este iPhone simulado no saca ningún sonido, tampoco el de una página cualquiera |
| [iPhone · Carta Avisos y su ícono](https://github.com/KlvinLopez/carta/actions/runs/53038813826/job/164233365327) | el ícono quedó en la pantalla de inicio y abre la app con «Activar» | Sí | — |
|  | Carta lo dice en vez de quedarse callada | Sí | — |
|  | no hay dirección de push, y es porque esta Mac es virtual: Apple no le da certificado al simulador | Sí | 493 intentos rechazados en un minuto |
| [Android · el teclado y las seis cifras](https://github.com/KlvinLopez/carta/actions/runs/53033570343/job/164215765670) | «Unirme a la mesa» abre la hoja al primer toque | Sí | 5 de 5 |
|  | con el teclado abierto se ven enteras las seis cifras | Sí | 5 de 5 |
|  | y «Entrar a la mesa» | Sí | 5 de 5 |
|  | que contesta al primer toque, sin deslizar ni guardar el teclado | Sí | 5 de 5 |
| [Android · el teclado y las seis cifras, con el arreglo de T-4.104](https://github.com/KlvinLopez/carta/actions/runs/51984457164/job/160728276572) | con el teclado abierto se ven enteras las seis cifras | Sí | 5 de 5 |
|  | y «Entrar a la mesa» | Sí | 5 de 5 |
|  | que contesta al primer toque, sin deslizar ni guardar el teclado | Sí | 5 de 5 |
| [Android · la nota](https://github.com/KlvinLopez/carta/actions/runs/53033570343/job/164215765723) | cerrando antes el teclado (control), la nota llega | Sí | 5 de 5 |
|  | sin cerrar el teclado, la nota llega | Sí | 5 de 5 |
| [Android · el teléfono del mesero](https://github.com/KlvinLopez/carta/actions/runs/53033570343/job/164215765666) | sin autorizar se ve un código y ningún nombre | Sí | — |
|  | sin comandas, silencio (el oído no inventa) | Sí | — |
|  | la comanda se ve en 1 segundo o menos | Sí | 0.29 s · 0.02 s · 0.06 s · 0.06 s · 0.68 s |
|  | y suena una sola vez, en 1 segundo o menos | Sí | 0.29 s · 0.02 s · 0.06 s · 0.07 s · 0.68 s |
|  | y vibra una vez cada una | Sí | 5 de 5 |
|  | tras el bloqueo (20, 20, 20, 20, 300 s) está al día en 3 segundos o menos | Sí | 0.00 s · 0.21 s · 0.00 s · 0.00 s · 0.00 s |
|  | dice «Sin conexión. Reintentando…» en un minuto o menos | Sí | 55.78 s · 18.71 s · 18.65 s |
|  | al volver, la comanda aparece sola en unos 10 segundos | Sí | 5.60 s · 6.13 s · 6.04 s |
|  | y suena al volver | Sí | 5.87 s · 6.55 s · 6.51 s |
|  | dado de baja, vuelve solo a la pantalla del código | Sí | 3.59 s · 0.04 s · 0.04 s · 0.09 s · 0.09 s |
|  | aprobado, pasa solo a los nombres en 10 segundos o menos | Sí | 3.58 s · 4.58 s · 4.71 s · 4.72 s · 4.75 s · 4.75 s |
| [Android · el teléfono del mesero, otra vez](https://github.com/KlvinLopez/carta/actions/runs/52020426013/job/160843317652) | sin autorizar se ve un código y ningún nombre | Sí | — |
|  | sin comandas, silencio (el oído no inventa) | Sí | — |
|  | la comanda se ve en 1 segundo o menos | Sí | 0.48 s · 0.12 s · 0.07 s · 0.06 s · 0.54 s |
|  | y suena una sola vez, en 1 segundo o menos | **No** | 0.92 s · 0.57 s · 0.49 s · 0.54 s · 1.03 s |
|  | tras el bloqueo (20, 20, 20, 20, 300 s) está al día en 3 segundos o menos | Sí | 0.00 s · 0.00 s · 0.00 s · 0.52 s · 0.00 s |
|  | dice «Sin conexión. Reintentando…» en un minuto o menos | Sí | 57.98 s · 18.71 s · 18.58 s |
|  | al volver, la comanda aparece sola en unos 10 segundos | Sí | 5.56 s · 6.08 s · 6.00 s |
|  | y suena al volver | Sí | 5.79 s · 6.57 s · 6.43 s |
|  | dado de baja, vuelve solo a la pantalla del código | Sí | 3.59 s · 0.13 s · 0.09 s · 0.11 s · 0.06 s |
|  | aprobado, pasa solo a los nombres en 10 segundos o menos | Sí | 3.07 s · 4.51 s · 4.76 s · 4.74 s · 4.76 s · 4.69 s |
| [Android · cada comanda se ve y suena, emulador 1 de 8](https://github.com/KlvinLopez/carta/actions/runs/52023667276/job/160853661047) | sin autorizar se ve un código y ningún nombre | Sí | — |
|  | sin comandas, silencio (el oído no inventa) | Sí | — |
|  | la comanda se ve en 1 segundo o menos | Sí | 0.11 s · 0.10 s · 0.11 s · 0.06 s · 0.10 s |
|  | y suena una sola vez, en 1 segundo o menos | Sí | 0.11 s · 0.10 s · 0.11 s · 0.06 s · 0.10 s |
|  | aprobado, pasa solo a los nombres en 10 segundos o menos | Sí | 3.15 s |
| [Android · cada comanda se ve y suena, emulador 2 de 8](https://github.com/KlvinLopez/carta/actions/runs/52023667276/job/160853661165) | sin autorizar se ve un código y ningún nombre | Sí | — |
|  | sin comandas, silencio (el oído no inventa) | Sí | — |
|  | la comanda se ve en 1 segundo o menos | Sí | 0.35 s · 0.19 s · 0.08 s · 0.10 s · 0.43 s |
|  | y suena una sola vez, en 1 segundo o menos | Sí | 0.35 s · 0.19 s · 0.08 s · 0.10 s · 0.44 s |
|  | aprobado, pasa solo a los nombres en 10 segundos o menos | Sí | 3.68 s |
| [Android · cada comanda se ve y suena, emulador 3 de 8](https://github.com/KlvinLopez/carta/actions/runs/52023667276/job/160853661016) | sin autorizar se ve un código y ningún nombre | Sí | — |
|  | sin comandas, silencio (el oído no inventa) | Sí | — |
|  | la comanda se ve en 1 segundo o menos | Sí | 0.39 s · 0.06 s · 0.09 s · 0.10 s · 0.13 s |
|  | y suena una sola vez, en 1 segundo o menos | Sí | 0.39 s · 0.06 s · 0.09 s · 0.10 s · 0.13 s |
|  | aprobado, pasa solo a los nombres en 10 segundos o menos | Sí | 3.66 s |
| [Android · cada comanda se ve y suena, emulador 4 de 8](https://github.com/KlvinLopez/carta/actions/runs/52023667276/job/160853661420) | sin autorizar se ve un código y ningún nombre | Sí | — |
|  | sin comandas, silencio (el oído no inventa) | Sí | — |
|  | la comanda se ve en 1 segundo o menos | Sí | 0.74 s · 0.52 s · 0.09 s · 0.26 s · 0.04 s |
|  | y suena una sola vez, en 1 segundo o menos | Sí | 0.74 s · 0.52 s · 0.09 s · 0.26 s · 0.04 s |
|  | aprobado, pasa solo a los nombres en 10 segundos o menos | Sí | 3.50 s |
| [Android · cada comanda se ve y suena, emulador 5 de 8](https://github.com/KlvinLopez/carta/actions/runs/52023667276/job/160853661116) | sin autorizar se ve un código y ningún nombre | Sí | — |
|  | sin comandas, silencio (el oído no inventa) | Sí | — |
|  | la comanda se ve en 1 segundo o menos | Sí | 0.41 s · 0.08 s · 0.45 s · 0.07 s · 0.38 s |
|  | y suena una sola vez, en 1 segundo o menos | Sí | 0.41 s · 0.08 s · 0.45 s · 0.08 s · 0.38 s |
|  | aprobado, pasa solo a los nombres en 10 segundos o menos | Sí | 3.37 s |
| [Android · cada comanda se ve y suena, emulador 6 de 8](https://github.com/KlvinLopez/carta/actions/runs/52023667276/job/160853661114) | sin autorizar se ve un código y ningún nombre | Sí | — |
|  | sin comandas, silencio (el oído no inventa) | Sí | — |
|  | la comanda se ve en 1 segundo o menos | Sí | 0.28 s · 0.26 s · 0.10 s · 0.12 s · 0.45 s |
|  | y suena una sola vez, en 1 segundo o menos | Sí | 0.28 s · 0.26 s · 0.11 s · 0.12 s · 0.45 s |
|  | aprobado, pasa solo a los nombres en 10 segundos o menos | Sí | 2.54 s |
| [Android · cada comanda se ve y suena, emulador 7 de 8](https://github.com/KlvinLopez/carta/actions/runs/52023667276/job/160853661048) | sin autorizar se ve un código y ningún nombre | Sí | — |
|  | sin comandas, silencio (el oído no inventa) | Sí | — |
|  | la comanda se ve en 1 segundo o menos | Sí | 0.66 s · 0.10 s · 0.50 s · 0.08 s · 0.47 s |
|  | y suena una sola vez, en 1 segundo o menos | Sí | 0.66 s · 0.10 s · 0.50 s · 0.08 s · 0.46 s |
|  | aprobado, pasa solo a los nombres en 10 segundos o menos | Sí | 3.08 s |
| [Android · cada comanda se ve y suena, emulador 8 de 8](https://github.com/KlvinLopez/carta/actions/runs/52023667276/job/160853661117) | sin autorizar se ve un código y ningún nombre | Sí | — |
|  | sin comandas, silencio (el oído no inventa) | Sí | — |
|  | la comanda se ve en 1 segundo o menos | Sí | 0.26 s · 0.07 s · 0.07 s · 0.07 s · 0.54 s |
|  | y suena una sola vez, en 1 segundo o menos | Sí | 0.26 s · 0.07 s · 0.07 s · 0.07 s · 0.54 s |
|  | aprobado, pasa solo a los nombres en 10 segundos o menos | Sí | 2.41 s |
| [Android · una mesa sin movimiento](https://github.com/KlvinLopez/carta/actions/runs/53033570343/job/164215765739) | sin autorizar se ve un código y ningún nombre | Sí | — |
|  | la mesa quieta sale arriba entre los 3 minutos y los 3 y medio | Sí | 3:27 |
|  | la mesa quieta suena una sola vez | Sí | 3:27 |
|  | «Todo bien» quita la fila | Sí | — |
|  | si llegó a los 3 minutos con el teléfono bloqueado, al desbloquear la fila se ve | Sí | 0.1 s |
|  | y no suena | Sí | — |
|  | aprobado, pasa solo a los nombres en 10 segundos o menos | Sí | 2.08 s |
| [Android · una mesa con dos teléfonos a la vez](https://github.com/KlvinLopez/carta/actions/runs/53033570343/job/164215765696) | las tres cuentas quedaron pagadas y la mesa, libre | Sí | — |
|  | lo que agrega otro se ve en 1 segundo o menos | Sí | 0.31 s · 0.04 s · 0.04 s · 0.05 s · 0.06 s |
|  | el mesero ve la comanda en 1 segundo o menos | Sí | 0.41 s · 0.37 s · 0.32 s · 0.26 s · 0.30 s |
|  | el comensal ve que su ronda está en cocina en 1 segundo o menos | Sí | 0.10 s · 0.13 s · 0.15 s · 0.16 s · 0.35 s |
|  | la tarjeta de la mesa dijo cada fase | Sí | Ordenando · 1 de 3 listos: 0 ms · Pagando: 37 ms · Por limpiar: 9 ms · Libre: 0 ms |
| [Android · cambiarse de mesa](https://github.com/KlvinLopez/carta/actions/runs/53033570343/job/164215765798) | dice en qué mesa estás y ofrece quedarte | Sí | sentado en la 1 |
|  | «Cambiarme a esta mesa» lo cambió 5 de 5 veces | Sí | 5 de 5; ahora está en la 6 |
|  | con algo pedido no ofrece cambiarse, dice por qué y te deja donde estabas | Sí | sentado en la 6 |
|  | «Seguir en la mesa» lo regresa a la suya | Sí | — |
| [Android · el panel del dueño](https://github.com/KlvinLopez/carta/actions/runs/53033570343/job/164215765775) | la dirección de antes lleva al panel en la suya | Sí | https://panel.carta.test:8443/admin/acceso |
|  | y dice que tu panel estrena dirección | Sí | — |
|  | entró a su menú con el enlace del correo | Sí | — |
|  | el panel dice que se copió | Sí | — |
|  | la comanda aparece sola en Pedidos en 1 segundo o menos | Sí | 0.96 s · 0.13 s · 0.17 s · 0.59 s · 0.13 s |
| [Android · los avisos de la dueña](https://github.com/KlvinLopez/carta/actions/runs/53033570343/job/164215765760) | el panel dice «Activado»: la de prueba llegó por Google, se enseñó y mandó su acuse | Sí | al intento 1 |
|  | el teléfono está bloqueado con número | Sí | — |
|  | Chrome ya no está entre las apps recientes | Sí | deslizando su tarjeta; procesos de Chrome: ninguno |
|  | el ajuste se puede cambiar tocando el teléfono | Sí | — |
|  | en uso: llega en menos de un minuto | Sí | 0.4 s · 1.0 s · 0.4 s · 0.5 s · 1.4 s |
|  | bloqueado: llega en menos de un minuto | Sí | 0.4 s · 0.4 s · 0.4 s · 0.4 s · 0.4 s |
|  | Chrome cerrado y bloqueado: llega en menos de un minuto | Sí | 0.9 s · 0.4 s · 0.4 s · 0.4 s · 0.4 s |
|  | sueño ligero: no llega, y sale en cuanto el teléfono despierta (es un límite de Chrome) | Sí | dormido, 0 de 5; al despertar, 1.5 s |
|  | sueño profundo: no llega, y sale en cuanto el teléfono despierta (es un límite de Chrome) | Sí | dormido, 0 de 5; al despertar, 1.7 s |
|  | sueño profundo, con Chrome sin límite de batería: llega en menos de 4 minutos | Sí | 0.4 s · 0.4 s · 0.4 s · 61.7 s · 179.3 s |
|  | tras «Salir» ese teléfono ya no está en la lista | Sí | 0 en la lista |
| [Android · los avisos con el teléfono quieto 42 minutos](https://github.com/KlvinLopez/carta/actions/runs/51914406065/job/160506893429) | el panel dice «Activado»: la de prueba llegó por Google, se enseñó y mandó su acuse | Sí | al intento 1 |
|  | bloqueado y sin tocarlo 42 minutos: cada aviso llega en menos de 4 minutos | **No** | 7 de 19 a tiempo; el que más esperó, 17.3 min |
|  | Chrome ya no está entre las apps recientes | Sí | deslizando su tarjeta; procesos de Chrome: ninguno |
| [Android · los avisos con el teléfono quieto 42 minutos y Chrome sin restricciones](https://github.com/KlvinLopez/carta/actions/runs/53033884877/job/164216799982) | el panel dice «Activado»: la de prueba llegó por Google, se enseñó y mandó su acuse | Sí | al intento 1 |
|  | Chrome quedó «Sin restricciones» tocando los Ajustes | Sí | — |
|  | bloqueado y sin tocarlo 42 minutos: cada aviso llega en menos de 4 minutos | Sí | 19 de 19 a tiempo; el que más esperó, 0.0 min |
|  | Chrome ya no está entre las apps recientes | Sí | deslizando su tarjeta; procesos de Chrome: ninguno |
| [Android · la cámara lee el QR](https://github.com/KlvinLopez/carta/actions/runs/53033570343/job/164215765707) | este Chrome trae lector de QR | Sí | ["aztec","code_128","code_39","code_93","codabar","data_matrix","ean_13","ean_8","itf","pdf417","qr_code","upc_a","upc_e"] |
|  | la cámara está encendida y tiene delante el QR de una mesa | Sí | 1 QR a la vista |
|  | y con ése Carta no escribe nada | Sí | el campo dice «» |
|  | la cámara leyó el código y el aparato quedó autorizado, 5 de 5 veces | Sí | 0.5 s · 0.6 s · 0.9 s · 0.5 s · 0.6 s |

<!-- /tabla:medido -->

### Los controles

El mismo guion, con Carta rota a propósito. Si no sale en rojo, la prueba no vigila nada.

<!-- tabla:controles -->

| Control | Qué salió en rojo |
|---|---|
| [iPhone · control: la nota corregida con la red lenta, antes del último arreglo de T-4.97](https://github.com/KlvinLopez/carta/actions/runs/51987834201/job/160739352886) | con la red lenta, corregida después de tocar «Confirmar»: llega la del campo: 0 de 5 |
| [iPhone · control: la nota, sin guardarla](https://github.com/KlvinLopez/carta/actions/runs/53033570343/job/164216069488) | cerrando antes el teclado (control), la nota llega: 0 de 5<br>sin cerrar el teclado, la nota llega: 0 de 5 |
| [iPhone · control: escribir y cerrar la hoja, sin la segunda parte de T-4.107, en iOS 18](https://github.com/KlvinLopez/carta/actions/runs/52001343610/job/160782458309) | tras escribir una nota y cerrar la hoja, el menú sigue donde estaba: 0 de 5 (quedó en 500, 500, 500, 500, 500 y estaba en 300)<br>al cerrar la hoja con el teclado todavía abierto, el menú sigue donde estaba: 0 de 5 (quedó en 500, 500, 500, 500, 500 y estaba en 300) |
| [iPhone · control: deslizar una hoja, con el fondo suelto](https://github.com/KlvinLopez/carta/actions/runs/53033570343/job/164216069609) | el fondo suelto · la lista: la hoja sí: 2 de 3<br>el fondo suelto · el encabezado: lo de atrás no se mueve: 0 de 3 (se movió 100, 100, 97)<br>el fondo suelto · el espacio de abajo: lo de atrás no se mueve: 0 de 3 (se movió 357, 332, 204)<br>el fondo suelto · el fondo oscuro: lo de atrás no se mueve: 0 de 3 (se movió -300, -175, -185) |
| [iPhone · control: la mesa, sin avisos](https://github.com/KlvinLopez/carta/actions/runs/53033570343/job/164216069501) | lo que agrega otro se ve en 1 segundo o menos: 2.67 s · 2.21 s · 2.23 s · 2.30 s · 2.03 s<br>el mesero ve la comanda en 1 segundo o menos: 4.80 s · 3.78 s · 4.60 s<br>el comensal ve que su ronda está en cocina en 1 segundo o menos: 5.36 s · 7.87 s · no |
| [iPhone · control: el panel, sin avisos](https://github.com/KlvinLopez/carta/actions/runs/53033570343/job/164216069569) | la comanda aparece sola en Pedidos en 1 segundo o menos: 0.89 s · 4.56 s · 4.07 s · 3.94 s · 3.45 s |
| [iPhone · control: cambiarse, sin pedir el cambio](https://github.com/KlvinLopez/carta/actions/runs/53033570343/job/164216069728) | «Cambiarme a esta mesa» lo cambió 5 de 5 veces: 0 de 5; ahora está en la 1 |
| [iPhone · control: el mesero, sin avisos ni sonido](https://github.com/KlvinLopez/carta/actions/runs/53033570343/job/164216069668) | la comanda se ve en 1 segundo o menos: 0.10 s · 3.59 s · 3.67 s · 3.68 s · 3.25 s |
| [Android · control: la nota, sin guardarla](https://github.com/KlvinLopez/carta/actions/runs/53033570343/job/164215765628) | cerrando antes el teclado (control), la nota llega: 0 de 5<br>sin cerrar el teclado, la nota llega: 0 de 5 |
| [Android · control: el mesero, sin avisos ni sonido](https://github.com/KlvinLopez/carta/actions/runs/53033570343/job/164215765645) | la comanda se ve en 1 segundo o menos: 3.23 s · 3.52 s · 3.97 s · 3.65 s · 3.63 s<br>y suena una sola vez, en 1 segundo o menos: no · no · no · no · no |
| [Android · control: una mesa sin movimiento, sin sonido](https://github.com/KlvinLopez/carta/actions/runs/53033570343/job/164215765718) | la mesa quieta suena una sola vez: no sonó |
| [Android · control: la mesa, sin avisos](https://github.com/KlvinLopez/carta/actions/runs/53033570343/job/164215765744) | lo que agrega otro se ve en 1 segundo o menos: 1.09 s · 2.10 s · 2.21 s · 2.17 s · 2.23 s<br>el mesero ve la comanda en 1 segundo o menos: 4.22 s<br>el comensal ve que su ronda está en cocina en 1 segundo o menos: 1.84 s<br>la tarjeta de la mesa dijo cada fase: Ordenando · 1 de 3 listos: 538 ms · ronda 2: Ordenando: no |
| [Android · control: cambiarse, sin pedir el cambio](https://github.com/KlvinLopez/carta/actions/runs/53033570343/job/164215765679) | «Cambiarme a esta mesa» lo cambió 5 de 5 veces: 0 de 5; ahora está en la 1 |
| [Android · control: el panel, sin avisos](https://github.com/KlvinLopez/carta/actions/runs/53033570343/job/164215765762) | la comanda aparece sola en Pedidos en 1 segundo o menos: 2.31 s · 3.97 s · 3.87 s · 4.04 s · 3.83 s |
| [Android · control: los avisos, con el worker mudo](https://github.com/KlvinLopez/carta/actions/runs/53033570343/job/164215765717) | el panel dice «Activado»: la de prueba llegó por Google, se enseñó y mandó su acuse: Avisos  Si una comanda lleva 10 minutos sin atender, avisamos a tu personal. Si pasa de 25 minutos, a ti (a los 10 si nadie del personal lo recibe).  No nos llegó la confirmación. Prueba otra vez.  Activar en este teléfono Android Falta que confirme. Todavía no recibe avisos. Quitar Android Falta que confirme. Todavía no recibe avisos. Quitar Android Falta que confirme. Todavía no recibe avisos. Quitar Conectar un iPhone<br>en uso: llega en menos de un minuto: no llegó · no llegó · no llegó · no llegó · no llegó<br>bloqueado: llega en menos de un minuto: no llegó · no llegó · no llegó · no llegó · no llegó<br>Chrome cerrado y bloqueado: llega en menos de un minuto: no llegó · no llegó · no llegó · no llegó · no llegó<br>sueño ligero: no llega, y sale en cuanto el teléfono despierta (es un límite de Chrome): dormido, 0 de 5; al despertar, tampoco<br>sueño profundo: no llega, y sale en cuanto el teléfono despierta (es un límite de Chrome): dormido, 0 de 5; al despertar, tampoco<br>sueño profundo, con Chrome sin límite de batería: llega en menos de 4 minutos: no llegó · no llegó · no llegó · no llegó · no llegó<br>tras «Salir» ese teléfono ya no está en la lista: 1 en la lista |

<!-- /tabla:controles -->

- **El teclado y la hoja** tienen por control el código de antes de cada arreglo, que sale en rojo en la tabla de arriba.
- **La cámara** lo lleva dentro: con otro QR colgado enfrente, Carta no escribe nada.
- **Sin control:** `ios-personal` e `ios-avisos`. Enseñan qué hace iOS con el ícono y con el permiso. Un verde ahí dice que el paso se pudo hacer, no que la prueba notaría una falla de Carta.
- **Sin control: la vibración** del mesero en Android. Con el mesero roto, esa fila siguió en «Sí»: el control calla los avisos y el sonido, no la vibración.

### La campana del mesero en Android

El grabador del emulador entrega el sonido tarde, así que se anotan las dos horas de cada comanda, contadas desde que se confirmó: cuándo pidió la página el tono (lo dice Chrome) y cuándo lo oyó el grabador. El plazo de 1 segundo (el entregable de la Fase 3 y el paso a mano de [`ensayo.md`](../piloto/ensayo.md): «el mesero oye la comanda en ≤ 1 s») no cambió. Desde la vuelta de la v0.3.0, el guion lo mide hasta que la página pide el tono, y la grabación sigue comprobando que suena una sola vez. Las filas de la tabla «Lo que comprobó» de corridas anteriores a ese cambio dan la hora del grabador.

<!-- tabla:campanas -->

| Corrida | Comandas | La página pidió el tono | Grabadas una vez | Pidió el tono a los | Se grabó a los |
|---|---|---|---|---|---|
| [Android · el teléfono del mesero](https://github.com/KlvinLopez/carta/actions/runs/52020426013/job/160843317613) | 5 | 5 | 5 | 0.08 a 0.47 s | 0.49 a 0.93 s |
| [Android · el teléfono del mesero](https://github.com/KlvinLopez/carta/actions/runs/53033570343/job/164215765666) | 5 | 5 | 5 | 0.02 a 0.68 s | 0.47 a 1.13 s |
| [Android · el teléfono del mesero, otra vez](https://github.com/KlvinLopez/carta/actions/runs/52020426013/job/160843317652) | 5 | 5 | 5 | 0.07 a 0.54 s | 0.49 a 1.03 s |
| [Android · cada comanda se ve y suena, emulador 1 de 8](https://github.com/KlvinLopez/carta/actions/runs/52023667276/job/160853661047) | 5 | 5 | 5 | 0.06 a 0.11 s | 0.54 a 0.61 s |
| [Android · cada comanda se ve y suena, emulador 2 de 8](https://github.com/KlvinLopez/carta/actions/runs/52023667276/job/160853661165) | 5 | 5 | 5 | 0.08 a 0.44 s | 0.59 a 0.92 s |
| [Android · cada comanda se ve y suena, emulador 3 de 8](https://github.com/KlvinLopez/carta/actions/runs/52023667276/job/160853661016) | 5 | 5 | 5 | 0.06 a 0.39 s | 0.51 a 0.83 s |
| [Android · cada comanda se ve y suena, emulador 4 de 8](https://github.com/KlvinLopez/carta/actions/runs/52023667276/job/160853661420) | 5 | 5 | 5 | 0.04 a 0.74 s | 0.46 a 1.22 s |
| [Android · cada comanda se ve y suena, emulador 5 de 8](https://github.com/KlvinLopez/carta/actions/runs/52023667276/job/160853661116) | 5 | 5 | 5 | 0.08 a 0.45 s | 0.51 a 0.89 s |
| [Android · cada comanda se ve y suena, emulador 6 de 8](https://github.com/KlvinLopez/carta/actions/runs/52023667276/job/160853661114) | 5 | 5 | 5 | 0.11 a 0.45 s | 0.57 a 0.90 s |
| [Android · cada comanda se ve y suena, emulador 7 de 8](https://github.com/KlvinLopez/carta/actions/runs/52023667276/job/160853661048) | 5 | 5 | 5 | 0.08 a 0.66 s | 0.52 a 1.16 s |
| [Android · cada comanda se ve y suena, emulador 8 de 8](https://github.com/KlvinLopez/carta/actions/runs/52023667276/job/160853661117) | 5 | 5 | 5 | 0.07 a 0.54 s | 0.52 a 1.01 s |

El grabador del emulador oyó cada tono después de que la página lo pidió: mediana de 456 ms, de 402 a 525 (55 campanas).

<!-- /tabla:campanas -->

En la primera corrida de la vuelta de la v0.3.0 no se grabó ninguna de las cinco comandas, y sí las tres del regreso de la red. Esa corrida no llevaba el registro de tonos, así que no se sabe si falló la página o el emulador. No volvió a faltar en ninguna de las corridas de la tabla.

### Un «Sin conexión» que era del servidor de prueba

En dos trabajos, al tocar «Unirme a la mesa» salió «Sin conexión. Revisa tu señal e inténtalo de nuevo.» y la petición no llegó al servidor. El servidor de prueba cerraba las conexiones sin uso a los 6 s (el plazo de Node) y los dos toques cayeron justo ahí. Entre el teléfono y Cloudflare ese plazo es de 400 s ([límites de conexión](https://developers.cloudflare.com/fundamentals/reference/connection-limits/), consultada el 26 de diciembre de 2026).

Se probó en los dos sentidos, en iOS 18 y en iOS 26: con el corte de 6 s volvió a salir, y con 400 s no salió ninguna vez (filas «el toque cuando el servidor está por cerrar la conexión» y «lo mismo, sin cortar» de la tabla «Lo que comprobó»). Cuando sale, el segundo toque entra sin hacer nada más. Desde entonces el servidor de prueba usa 400 s.

### Toques que no hicieron nada

En la vuelta de la v0.3.0 hubo toques en el iPhone que no hicieron nada y sin ningún aviso: en «Unirme a la mesa», tanto en la pantalla «Te dieron entrada» como en el botón de la barra del menú, y en «Pedir otra vez». Cuántos toques se dieron en total en la primera corrida no quedó registrado. Desde entonces cada toque deja su rastro (`rastro.mjs`), y se repitió en los dos sitios, en iOS 18 y en iOS 26:

- **En el botón de la barra del menú volvió a pasar en las dos versiones.** El dedo llegó al botón y el navegador canceló el toque (`pointercancel` y `touchcancel`) antes de convertirlo en `click`. El botón no se movió, la página no se deslizó, no había peticiones en camino, y el segundo toque abrió la hoja.
- En «Pedir otra vez» no se perdió ninguno.
- En la primera página de control, que no es de Carta, no se perdió ninguno; con la tasa vista, sus toques eran pocos para descartar nada.

Las cuentas, en las filas «en la barra del menú» y «Pedir otra vez» de la tabla «Lo que comprobó».

Después se alternaron en el mismo iPhone cuatro páginas con el botón en el mismo sitio (`cancela.mjs`), tocando a los pocos segundos de abrir la pestaña y sin que Appium entrara a la página:

<!-- tabla:cancela -->

| Toques cancelados | A · el menú de Carta | B · ajena, un solo botón | C · ajena, larga, con barra fija y carrusel | D · el menú sin carrusel |
|---|---|---|---|---|
| [iPhone · por qué se cancela un toque, cuatro páginas](https://github.com/KlvinLopez/carta/actions/runs/52035384086/job/160891735105) | 0 de 49 | 1 de 50 | 0 de 50 | 0 de 49 |
| [iPhone · por qué se cancela un toque, cuatro páginas, en iOS 18](https://github.com/KlvinLopez/carta/actions/runs/52035384086/job/160891735080) | 0 de 49 | 0 de 50 | 0 de 50 | 0 de 49 |

<!-- /tabla:cancela -->

**El navegador cancela toques también en una página que no es de Carta**: una con un solo botón, sin código de Carta, sin animaciones y sin nada que deslizar, perdió uno con el mismo rastro (el dedo en el botón, `pointercancel` y `touchcancel`, sin `click`). Es de Safari o del simulador, y se cierra ahí: no hay nada que cambiar en Carta. Con un solo caso no se sabe cada cuánto pasa, ni si los dos de la barra del menú salieron de lo mismo; en esas corridas, además, Appium entraba a la página justo antes de tocar.

### «Mi orden» se queda deslizada tras confirmar con el teclado abierto

En el iPhone, en iOS 18 y en iOS 26, al confirmar la orden sin cerrar el teclado, la hoja «Mi orden» puede quedar deslizada hasta abajo cuando la ronda ya salió: «Pedir otra vez» queda fuera de la vista y hay que subir para alcanzarlo. Pasa cuando la lista de rondas ya es larga. Cerrando el teclado antes de confirmar no pasa. Queda como tarea para después de la v0.3.0.

![«Mi orden» deslizada, en iOS 18 y en iOS 26](2026-12-26-mi-orden-deslizada.png)

Rondas en que «Pedir otra vez» quedó fuera de la vista:

<!-- tabla:deslizada -->

| Corrida | Confirmando con el teclado abierto | Cerrándolo antes |
|---|---|---|
| [iPhone · la nota](https://github.com/KlvinLopez/carta/actions/runs/52020426013/job/160843586632) | 1 de 4 (desde la 7.ª) | ninguna de 5 |
| [iPhone · la nota](https://github.com/KlvinLopez/carta/actions/runs/52031627830/job/160879496532) | 2 de 5 (desde la 7.ª) | ninguna de 5 |
| [iPhone · la nota](https://github.com/KlvinLopez/carta/actions/runs/53033570343/job/164216069574) | 2 de 5 (desde la 7.ª) | ninguna de 5 |
| [iPhone · la nota, en iOS 18](https://github.com/KlvinLopez/carta/actions/runs/52020426013/job/160843586560) | 3 de 5 (desde la 5.ª) | ninguna de 5 |
| [iPhone · la nota, en iOS 18](https://github.com/KlvinLopez/carta/actions/runs/53033570343/job/164216069446) | 3 de 5 (desde la 5.ª) | ninguna de 5 |
| [iPhone · «Pedir otra vez» con la hoja abierta, 26 veces](https://github.com/KlvinLopez/carta/actions/runs/52028740834/job/160869993864) | 10 de 13 (desde la 7.ª) | ninguna de 13 |
| [iPhone · «Pedir otra vez» con la hoja abierta, 26 veces, en iOS 18](https://github.com/KlvinLopez/carta/actions/runs/52028740834/job/160869993878) | 11 de 13 (desde la 5.ª) | ninguna de 13 |
| [Android · la nota](https://github.com/KlvinLopez/carta/actions/runs/52020426013/job/160843317653) | ninguna de 5 | ninguna de 5 |
| [Android · la nota](https://github.com/KlvinLopez/carta/actions/runs/53033570343/job/164215765723) | ninguna de 5 | ninguna de 5 |

<!-- /tabla:deslizada -->

### La vuelta final de la v0.3.0

Del 31 de diciembre, sobre `21223605` ([corrida](https://github.com/KlvinLopez/carta/actions/runs/53033570343)): 34 de 35 pruebas en verde y una en rojo, «Carta Avisos y su ícono» en el iPhone. Los 13 controles cayeron en lo que debían. El trabajo de los 42 minutos se pidió aparte y salió en verde (§2). Ningún rojo fue de Carta.

**El rojo.** La primera vez, Safari saca solo un consejo («Accede a tus marcadores, el menú Compartir…»). Salió justo antes del toque a «…» y se lo comió: el menú no abrió y el guion no encontró «Compartir». La página de Carta estaba entera.

Las repeticiones, con el mismo código:

- [La primera](https://github.com/KlvinLopez/carta/actions/runs/53038813826), entera en verde.
- [La segunda](https://github.com/KlvinLopez/carta/actions/runs/53041011737) pasó «…» y falló más adelante. «Activar» ya estaba pintado, pero Appium le seguía preguntando a Safari, que ya no corría («is not running, possibly crashed»).

**El arreglo del guion:** espera a que Safari termine de cargar, cierra el consejo y vuelve a tocar «…» si el menú no abrió. Se probó en [otra corrida](https://github.com/KlvinLopez/carta/actions/runs/53043289206) con los dos trabajos que ponen un ícono. En los dos el ícono quedó puesto, y en el de Avisos el consejo salió y el guion lo cerró. Los dos acabaron en rojo más adelante:

- **Carta Avisos,** en el mismo sitio que la segunda repetición. Es un límite de la herramienta, no de Carta, y queda sin arreglar.
- **El ícono del personal:** el navegador canceló el toque en «Entrar» del PIN (`pointercancel` y `touchcancel`, sin `click` y sin petición). Es el rastro de «Toques que no hicieron nada», más arriba. No se repitió: con el mismo código de Carta, ese trabajo había llegado al final en la vuelta, con sólo el rojo ya conocido del ícono (T-4.71).

Las tablas de §3 no llevan la corrida del arreglo: habría cambiado la fila completa del ícono del personal por una a medias.

**Lo que esta vuelta no tocó.** Ningún trabajo recarga la página a media sesión, corta la red justo al agregar ni desliza mientras el menú carga. Los casos de T-4.121, T-4.140, T-4.144, T-4.145 y T-4.160 no los comprobó ningún teléfono de esta vuelta.

### Cuánto tarda y cuánto cuesta

<!-- tabla:minutos -->

| Prueba | Minutos del trabajo entero | De ellos, el guion | Corridas |
|---|---|---|---|
| iPhone · el teclado y las seis cifras | 6.3 | 2.1 | 4 |
| iPhone · el teclado y las seis cifras, con el arreglo de T-4.104 (aparte) | 16.3 | 4.5 | 1 |
| iPhone · el teclado y las seis cifras, con el arreglo de T-4.104, en iOS 18 (aparte) | 11.2 | 2.8 | 1 |
| iPhone · el teclado y las seis cifras, con el arreglo de T-4.107 (aparte) | 12.1 | 3.7 | 1 |
| iPhone · el teclado y las seis cifras, con el arreglo de T-4.107, en iOS 18 (aparte) | 10.5 | 2.9 | 1 |
| iPhone · el teclado y las seis cifras, en iOS 18 | 7.7 | 2.3 | 3 |
| iPhone · la nota | 18.7 | 9.7 | 12 |
| iPhone · la nota, con el arreglo de T-4.97 (aparte) | 18.5 | 11.7 | 9 |
| iPhone · la nota, con el arreglo de T-4.97, en iOS 18 (aparte) | 17.7 | 11.6 | 1 |
| iPhone · la nota corregida con la red lenta, con el arreglo de T-4.97 (aparte) | 17.6 | 10.3 | 3 |
| iPhone · la nota corregida con la red lenta, con el arreglo de T-4.97, en iOS 18 (aparte) | 17.1 | 9.1 | 3 |
| iPhone · control: la nota corregida con la red lenta, antes del último arreglo de T-4.97 (aparte) | 18.0 | 9.8 | 4 |
| iPhone · control: la nota, sin guardarla | 14.4 | 8.0 | 4 |
| iPhone · la nota, en iOS 18 | 13.9 | 6.7 | 5 |
| iPhone · deslizar una hoja abierta | 22.0 | 17.8 | 5 |
| iPhone · escribir una nota y cerrar la hoja: dónde queda el menú (aparte) | 11.2 | 3.5 | 1 |
| iPhone · escribir una nota y cerrar la hoja: dónde queda el menú, en iOS 18 (aparte) | 8.3 | 2.4 | 1 |
| iPhone · escribir una nota y cerrar la hoja: dónde queda el menú, con el arreglo de T-4.107 (aparte) | 10.0 | 2.7 | 1 |
| iPhone · escribir una nota y cerrar la hoja: dónde queda el menú, con el arreglo de T-4.107, en iOS 18 (aparte) | 9.1 | 2.3 | 1 |
| iPhone · deslizar una hoja abierta, con html también sin desborde (aparte) | 22.7 | 15.1 | 1 |
| iPhone · deslizar una hoja abierta, con html también sin desborde, en iOS 18 (aparte) | 17.9 | 10.7 | 1 |
| iPhone · deslizar una hoja abierta, con la segunda parte de T-4.107 (aparte) | 30.6 | 21.4 | 1 |
| iPhone · deslizar una hoja abierta, con la segunda parte de T-4.107, en iOS 18 (aparte) | 25.5 | 18.4 | 1 |
| iPhone · control: escribir y cerrar la hoja, sin la segunda parte de T-4.107, en iOS 18 (aparte) | 11.0 | 4.7 | 1 |
| iPhone · deslizar una hoja que no es de Carta, con el fondo detenido de seis maneras (aparte) | 15.8 | 8.6 | 1 |
| iPhone · deslizar una hoja que no es de Carta, en iOS 18 (aparte) | 14.2 | 8.4 | 2 |
| iPhone · deslizar una hoja abierta, con el arreglo de T-4.107 (aparte) | 17.9 | 13.4 | 1 |
| iPhone · deslizar una hoja abierta, con el arreglo de T-4.107, en iOS 18 (aparte) | 23.1 | 15.4 | 1 |
| iPhone · una hoja corta, la nota que no cabe y ampliar, con el arreglo de T-4.107 (aparte) | 6.1 | 2.2 | 1 |
| iPhone · deslizar una hoja abierta, con el arreglo de T-4.104 (aparte) | 23.9 | 15.1 | 1 |
| iPhone · escribir y cerrar la hoja, con la segunda parte de T-4.107 (aparte) | 13.1 | 5.8 | 1 |
| iPhone · escribir y cerrar la hoja, con la segunda parte de T-4.107, en iOS 18 (aparte) | 8.5 | 4.2 | 1 |
| iPhone · deslizar una hoja abierta, en iOS 18 | 24.8 | 19.5 | 4 |
| iPhone · control: deslizar una hoja, con el fondo suelto | 10.8 | 3.6 | 3 |
| iPhone · el toque en «Unirme a la mesa», veinte veces (aparte) | 13.3 | 4.3 | 1 |
| iPhone · el toque en «Unirme a la mesa», veinte veces, en iOS 18 (aparte) | 9.2 | 4.0 | 1 |
| iPhone · control: veinte toques en una página que no es de Carta, en iOS 18 (aparte) | 10.2 | 3.6 | 1 |
| iPhone · el toque cuando el servidor está por cerrar la conexión (aparte) | 14.5 | 6.4 | 1 |
| iPhone · el toque cuando el servidor está por cerrar la conexión, en iOS 18 (aparte) | 11.2 | 4.8 | 1 |
| iPhone · lo mismo, sin cortar la conexión en 400 s (aparte) | 11.1 | 6.2 | 1 |
| iPhone · lo mismo, sin cortar la conexión en 400 s, en iOS 18 (aparte) | 11.2 | 5.1 | 1 |
| iPhone · el «Unirme a la mesa» de la barra del menú, 25 veces (aparte) | 11.5 | 4.3 | 1 |
| iPhone · el «Unirme a la mesa» de la barra del menú, 25 veces, en iOS 18 (aparte) | 9.9 | 4.1 | 1 |
| iPhone · «Pedir otra vez» con la hoja abierta, 26 veces (aparte) | 24.3 | 17.8 | 1 |
| iPhone · «Pedir otra vez» con la hoja abierta, 26 veces, en iOS 18 (aparte) | 17.2 | 13.4 | 1 |
| iPhone · por qué se cancela un toque, cuatro páginas (aparte) | 26.6 | 18.5 | 1 |
| iPhone · por qué se cancela un toque, cuatro páginas, en iOS 18 (aparte) | 26.4 | 18.4 | 1 |
| iPhone · el ícono del personal y «Usar este teléfono» | 7.5 | 3.2 | 7 |
| iPhone · una mesa, y el mesero en un navegador | 11.8 | 4.4 | 9 |
| iPhone · control: la mesa, sin avisos | 11.9 | 5.3 | 4 |
| iPhone · el panel del dueño | 9.2 | 3.1 | 9 |
| iPhone · control: el panel, sin avisos | 13.7 | 5.3 | 4 |
| iPhone · cambiarse de mesa | 9.4 | 3.5 | 6 |
| iPhone · control: cambiarse, sin pedir el cambio | 6.9 | 1.7 | 3 |
| iPhone · el teléfono del mesero | 20.5 | 12.5 | 9 |
| iPhone · control: el mesero, sin avisos ni sonido | 11.1 | 2.9 | 4 |
| iPhone · una mesa sin movimiento | 16.7 | 9.1 | 5 |
| iPhone · Carta Avisos y su ícono | 11.2 | 4.0 | 10 |
| Android · el teclado y las seis cifras | 4.9 | 1.4 | 4 |
| Android · el teclado y las seis cifras, con el arreglo de T-4.104 (aparte) | 4.6 | 1.4 | 1 |
| Android · la nota | 6.0 | 3.2 | 12 |
| Android · control: la nota, sin guardarla | 6.5 | 3.3 | 5 |
| Android · el teléfono del mesero | 13.9 | 10.8 | 12 |
| Android · el teléfono del mesero, otra vez (aparte) | 14.3 | 10.8 | 2 |
| Android · cada comanda se ve y suena, emulador 1 de 8 (aparte) | 4.3 | 1.1 | 1 |
| Android · cada comanda se ve y suena, emulador 2 de 8 (aparte) | 3.6 | 1.1 | 1 |
| Android · cada comanda se ve y suena, emulador 3 de 8 (aparte) | 3.4 | 1.0 | 1 |
| Android · cada comanda se ve y suena, emulador 4 de 8 (aparte) | 3.8 | 1.1 | 1 |
| Android · cada comanda se ve y suena, emulador 5 de 8 (aparte) | 4.1 | 1.2 | 1 |
| Android · cada comanda se ve y suena, emulador 6 de 8 (aparte) | 4.3 | 1.3 | 1 |
| Android · cada comanda se ve y suena, emulador 7 de 8 (aparte) | 4.6 | 1.2 | 1 |
| Android · cada comanda se ve y suena, emulador 8 de 8 (aparte) | 4.4 | 1.2 | 1 |
| Android · control: el mesero, sin avisos ni sonido | 4.4 | 1.6 | 5 |
| Android · una mesa sin movimiento | 11.5 | 8.3 | 5 |
| Android · control: una mesa sin movimiento, sin sonido | 11.2 | 8.1 | 3 |
| Android · una mesa con dos teléfonos a la vez | 7.2 | 2.8 | 10 |
| Android · control: la mesa, sin avisos | 8.5 | 2.7 | 6 |
| Android · cambiarse de mesa | 4.0 | 1.3 | 4 |
| Android · control: cambiarse, sin pedir el cambio | 4.2 | 1.2 | 4 |
| Android · el panel del dueño | 4.7 | 1.5 | 8 |
| Android · control: el panel, sin avisos | 4.1 | 1.7 | 3 |
| Android · los avisos de la dueña | 20.8 | 17.0 | 15 |
| Android · control: los avisos, con el worker mudo | 10.8 | 6.5 | 3 |
| Android · los avisos con el teléfono quieto 42 minutos (aparte) | 45.7 | 43.7 | 1 |
| Android · los avisos con el teléfono quieto 42 minutos y Chrome sin restricciones (aparte) | 47.3 | 43.5 | 3 |
| Android · la cámara lee el QR | 5.5 | 1.6 | 14 |
| **Una vuelta de todo** | **377** (248 de Mac y 128 de Linux) | | |

Lo que dice «aparte» sólo corre si se pide por su nombre.

<!-- /tabla:minutos -->

- **Hoy no cuesta nada.** En un repositorio público, estas máquinas son «free and unlimited» ([GitHub, máquinas](https://docs.github.com/en/actions/reference/runners/github-hosted-runners)), con cinco Macs a la vez como máximo ([límites](https://docs.github.com/en/actions/reference/limits)).
- **Cuando el repositorio pase a privado (B12), sí.** La Mac cuesta 0.062 dólares por minuto y Linux, 0.006 ([precios](https://docs.github.com/en/billing/reference/actions-runner-pricing)). El plan gratis trae 12 dólares al mes y el Pro, 18 ([qué incluye](https://docs.github.com/en/billing/concepts/product-billing/github-actions)). Lo que sale por vuelta está en la §1: la completa no cabe en ese plan, la corta sí.
- Lo de GitHub se consultó el 26 de diciembre de 2026.

## 4. Línea por línea

**Cómo leerla.** «Máquina» quiere decir que ya corre sola. «En parte» dice qué queda. «Sólo un aparato» es lo que ninguna simulación enseña. La última columna dice de dónde sale la respuesta: **P**, probado aquí (§3); **D**, documentación con enlace; **S**, supuesto mío.

### P1 · La prueba con teléfonos

| Qué pide | Quién lo hace | Qué queda para un aparato | De dónde |
|---|---|---|---|
| A · Autorizar el aparato del mesero, elegir nombre y PIN | Máquina | Nada | P: `android-mesero`, `ios-personal` |
| B · Escanear el QR de la mesa | En parte: abre la dirección del QR | Que la app Cámara lo lea de una tarjeta impresa | P y S |
| B · Dar entrada, con las seis cifras o con el QR | Máquina | Nada | P: `android-mesa`, `android-cambio`, `ios-nota` |
| B · Los otros ven el platillo en 1 s | Máquina | La red del restaurante | P: `android-mesa` |
| B · La nota para la cocina en el iPhone | Máquina | Dictarla con la voz | P: `ios-nota` |
| B · El aparato suena en 1 s | En parte: en Android se graba lo que sale por la bocina | Que suene en el iPhone, y si se oye con ruido | P: `android-mesero`; `ios-mesero`, con su control |
| B · Atender, Servida, segunda ronda | Máquina | Nada | P: `android-mesa` |
| B · Bloqueado 5 min y al día en 3 s | En parte: Android con número y 5 min reales | El iPhone, que con poca memoria puede tirar la página | P: `android-mesero`; S |
| B · Lo que dice la tarjeta de la mesa en cada momento | Máquina | Nada | P: `android-mesa` |
| B · Las tres cuentas, los pagos y liberar | Máquina | Nada | P: `android-mesa` |
| C · Cambiarse de mesa, y que no deje si ya pediste | Máquina | Nada | P: `android-cambio` |
| D · El ícono del personal en el iPhone | Máquina | Nada. Hoy el ícono abre la portada del comensal, no la entrada del personal: lo arregla T-4.71 | P: `ios-personal` |
| D · Baja con la sesión abierta, y «Usar este teléfono» | Máquina | Nada | P: `ios-personal` |
| E · Mesa sin movimiento: suena una vez, «Todo bien», bloqueado no suena | Máquina. El sonido, sólo en Android | Que suene en el iPhone | P: `android-quieta`, `ios-quieta` |
| E · Con el interruptor de silencio puesto | Sólo un aparato | Todo | S: el simulador no tiene ese interruptor |
| F · El wifi se queda sin internet | Máquina: se calla la red sin cerrarla | El módem del restaurante | P: `android-mesero` |

### P11 · Seis pruebas del panel

| Qué pide | Quién lo hace | Qué queda para un aparato | De dónde |
|---|---|---|---|
| 1 · La dirección de antes lleva al panel y lo dice | Máquina | Nada | P: `android-panel`, `ios-panel` |
| 2 · Entrar con el enlace del correo | En parte: con un Google de mentira | El correo de verdad, en staging | P: `android-panel`, `ios-panel` |
| 2 · Entrar con Google | No se puede solo | Tu cuenta. Sirve desde la computadora o el iPhone | S: una sesión no tiene ni debe tener tu contraseña |
| 3 · Copiar «Entrada del personal» | Máquina | Nada | P: `android-panel`, `ios-panel` |
| 4 · El iPhone dice que no lee con la cámara y deja escribir | Máquina | Nada | P: `ios-panel` |
| 4 · El Android lee el QR con la cámara | Máquina: el QR se cuelga enfrente de la cámara | Una mano que tiembla y poca luz | P: `android-camara` |
| 5 · La comanda aparece sola en Pedidos | Máquina | Nada | P: `android-panel`, `ios-panel` |
| 6 · Menú, orden y cuenta en el iPhone | Máquina | Nada | P: `ios-nota`, `ios-mesa` |

### P22 · Los avisos

| Qué pide | Quién lo hace | Qué queda para un aparato | De dónde |
|---|---|---|---|
| A · Poner la llave en Railway | Sólo tú, en la computadora | No pide teléfono | S: una llave no pasa por una sesión |
| B · «Agregar a Inicio», el ícono y el permiso | Máquina | Nada | P: `ios-avisos` |
| B · Que le llegue y suene bloqueado | Sólo un aparato | Todo | P: iOS lo dice en su registro (§2) |
| C · Activar en el Android | Máquina, con los avisos de Google de verdad | Nada | P: `android-avisos` |
| C · Que llegue con Chrome cerrado y bloqueado | Máquina | El sonido del aviso, que lo pone Android | P: `android-avisos` |
| C · Que llegue tras 30 min quieto | Máquina: **llega a ratos, y puede tardar 17 min** (§2) | Confirmarlo una vez, si quieres | P: `android-reposo`; D |
| C · «Salir» lo quita de la lista | Máquina | Nada | P: `android-avisos` |

### P10 · El complemento

No hace falta. Ve la §6.

### Los demás pasos que piden algo tuyo

| Paso | ¿Puede hacerlo una sesión sola? | Qué le falta |
|---|---|---|
| P2 · Comparar el movimiento | En parte: puede grabar las dos pantallas lado a lado | El gusto es tuyo |
| P9 · Restaurar un respaldo | No | Tu llave de los respaldos, que ninguna sesión debe tener. El ensayo del panel de Railway tampoco. Los dos teléfonos del ensayo sí se pueden cambiar por dos ventanas del navegador |
| P13 · Fotos sueltas y reporte | No hoy | Un permiso de Railway para entrar a `api` de staging. Darlo a una sesión es una decisión de seguridad |
| P15 · Dar de baja un restaurante | En parte: todo menos Google | Tu cuenta y una segunda que nunca haya entrado. Es en computadora: no pide teléfono |
| P18 · Que Sentry y la caída te avisen | En parte: la sesión puede provocar el error y ver que llega a Sentry, si le das la contraseña de las métricas | Ver que el aviso llega a **tu** teléfono |

## 5. Rentar teléfonos de verdad

Leído el 26 de diciembre de 2026 en las páginas de cada empresa, con un lector que resume: antes de pagar algo hay que abrir la página. Los precios son en dólares.

| Granja | ¿Safari en un iPhone real, por script? | Lo que documenta de lo que nos falta | Precio | Mínimo para probar |
|---|---|---|---|---|
| [AWS Device Farm](https://aws.amazon.com/device-farm/pricing/) | Sí, con [Appium](https://docs.aws.amazon.com/devicefarm/latest/developerguide/appium-endpoint-interaction.html), iOS 15 a 27 | Prohíbe grabar el sonido. No dice nada de bloquear el teléfono ni de avisos web. Sin cámara simulada | 0.17 por minuto, sin mensualidad | 1,000 minutos gratis, una vez |
| [TestMu AI, antes LambdaTest](https://www.testmuai.com/pricing.md) | Sí | La única con [una imagen puesta delante de la cámara en Safari de iOS](https://www.testmuai.com/support/docs/camera-image-injection.md); hay que pedir que la activen | 249 al mes, o 199 al mes pagando el año (2,388) | 100 minutos gratis |
| [BrowserStack](https://www.browserstack.com/pricing?product=automate) | Sí, iPhone 17 | A mano deja [agregar a la pantalla de inicio](https://www.browserstack.com/support/faq/live/features-live/how-can-i-progressive-web-app-pwa-specific-scenarios-on-devices-in-live) y [oír el sonido](https://www.browserstack.com/docs/live/media/audio-streaming). Avisos, sólo de apps | 175 al mes pagando el año (2,100). Sólo a mano: 39 al mes | Entre 60 y 100 minutos, según la página |
| [Sauce Labs](https://saucelabs.com/pricing) | Sí | [Sonido en el video de la prueba](https://docs.saucelabs.com/mobile-apps/features/audio-capture/); la página habla de apps | 207 al mes, o 166 pagando el año | Prueba gratis sin minutos publicados |
| [TestingBot](https://testingbot.com/pricing) | Sí, iOS 26 y 27 | Avisos, sólo de apps. Cámara, sólo en emulador de Android | 60 una sola vez por 1,000 minutos que no caducan, o 70 al mes | 100 minutos gratis |
| [Kobiton](https://kobiton.com/pricing/) | Sí | La única que documenta [bloquear la pantalla](https://docs.kobiton.com/manual-testing/device-controls), a mano | 83 al mes con 500 minutos | Prueba gratis |
| [Samsung Remote Test Lab](https://developer.samsung.com/remote-test-lab) | No: sólo Galaxy | Teléfono real con `adb`. Prohíbe poner PIN. No transmite el sonido de avisos (dato de 2021) | Gratis | Todo |
| [Firebase Test Lab](https://firebase.google.com/docs/test-lab/usage-quotas-pricing) | No: sólo apps instaladas | Nada que nos sirva | 5 por hora de teléfono real | 30 minutos al día |

**Lo que ninguna resuelve:** ninguna dice en su documentación que un aviso web llegue a sus iPhone, y ninguna mueve el interruptor de silencio. Las que hablan de avisos hablan de apps instaladas.

**Cuidado con los datos.** BrowserStack borra el aparato al terminar. Sauce Labs dice que «A factory reset is not performed». AWS dice que «It is possible for data to persist between sessions» y guarda los videos 400 días. En cualquiera, sólo con el restaurante de prueba.

## 6. El complemento que mandaste (D14)

[web-agent-testers](https://github.com/pierridotite/web-agent-testers), leído el 26 de diciembre de 2026 por la web, sin instalarlo ni correrlo. Versión 0.2.0, licencia MIT, primera versión el 9 de diciembre: 17 días de vida.

**Qué hace.** Lanza tres agentes que visitan un sitio como si fueran personas distintas (hay siete personajes) y escriben qué les estorbó. Usa los navegadores de Playwright: Chromium, Firefox y WebKit.

**No sustituye a un teléfono,** y lo dice él mismo en [docs/browsers.md](https://github.com/pierridotite/web-agent-testers/blob/main/docs/browsers.md): «It is not iOS and not Safari», «no on-screen keyboard when a field takes focus» y «wat clicks, it does not tap». Tampoco cubre avisos, cámara, ícono ni sonido.

**Qué tan fino es,** según [su propia medición](https://github.com/pierridotite/web-agent-testers/blob/main/docs/benchmark.md): encontró 3 de 6 fallas puestas a propósito, con 4 falsas alarmas, a unos 0.48 dólares por visita.

**Qué conviene.** Copiar la idea, no instalarlo: un agente nuestro con un personaje y una meta («llegas con dos niños y quieres pagar por separado») que recorra Carta en local y diga dónde se atoró. Sirve para juzgar si algo se entiende, que es lo que nuestras pruebas no miden. Tres razones para no instalarlo: es muy nuevo, pide permiso para correr órdenes en la sesión, y nuestra prueba «la noche de La Ceiba» ya sienta a dieciséis personas a la vez y revisa la cuenta contra la base, cosa que él no hace.

## 7. La propuesta para Calvin

**Los teléfonos simulados hacen el trabajo largo. Tú haces 45 minutos, solo, con tu iPhone y tu computadora.**

- **Qué corre solo:** una mesa completa con dos Android a la vez, la nota para la cocina, cambiarse de mesa, el teléfono del mesero con su sonido, el bloqueo, el wifi que se queda sin internet, la mesa sin movimiento, el panel y los avisos en Android. En el iPhone, la nota, el teclado, el panel, el teléfono del mesero con el bloqueo y el wifi sin internet, la mesa sin movimiento, cambiarse de mesa, el ícono y el permiso de los avisos.
- **Cada cuándo:** antes de cada versión, junto a la noche de La Ceiba, y cuando una tarea toque algo que sólo se ve en un teléfono. Lo que tarda y lo que cuesta está en la §1. Nadie tiene que mirarlo: si algo sale en rojo, la sesión lo lee y lo corrige.
- **Qué te queda:**

| Paso | Antes | Ahora | Con qué |
|---|---|---|---|
| P11 · El panel | 20 min | 5 min | Tu iPhone |
| P1 · Los teléfonos | 2 h 15 min, cuatro aparatos y dos personas | 15 min, tú solo | Tu iPhone y tu computadora |
| P22 · Los avisos | 30 min, y media hora con el Android quieto | 25 min | Tu iPhone y tu computadora |
| P10 · El complemento | 45 min | Nada | — |
| **Total** | **3 h 50 min, y media hora de espera** | **45 min** | |

Los minutos de «Ahora» son mi estimación, no una medida.

- **No hace falta pagar nada.** Rentar un iPhone real no resuelve lo que falta: ninguna empresa dice que un aviso web llegue a los suyos.

## 8. Los pasos, reescritos

Listos para copiarse en el tablero. Van en este orden.

### P11 · Entrar a tu panel desde tu iPhone (5 min, tu iPhone)

*Por qué tú:* lo demás del panel ya lo comprobó un iPhone simulado. Falta entrar con tu cuenta de Google.

1. En el iPhone abre [staging.carta.cooking/admin](https://staging.carta.cooking/admin). Debe llevarte a panel-staging.carta.cooking.
2. Entra con Google. Debes ver tu menú. Si dice «The requested action is invalid», apúntalo y sigue.
3. En **Ajustes**, toca **Salir**. Entra otra vez, ahora con el enlace que llega a tu correo. Debes ver tu menú otra vez.
4. **Escríbeme** «P11 listo». Si algo no salió: «P11 falló», con cuál de los dos y qué decía la pantalla.

### P1 · Lo que sólo tu iPhone sabe (15 min, tu iPhone y tu computadora)

*Por qué tú:* una máquina ya sentó a la mesa, pidió, cobró y liberó. No tiene tu cámara, tu bocina ni tu bolsillo.

1. En la computadora abre [panel-staging.carta.cooking/admin](https://panel-staging.carta.cooking/admin) → **Mesas** → **Descargar QR (PDF)** y deja el PDF en pantalla. En otra pestaña, abre **Pedidos**.
2. Con la cámara del iPhone lee el QR de la primera mesa. Debe abrirse el menú. En **Pedidos** abre esa mesa → **Dar entrada**. En el iPhone toca **Unirme a la mesa** y escribe las seis cifras. Debes verlas mientras las escribes, y quedar sentado.
3. Agrega un platillo y abre «Mi orden». Desliza hacia arriba con el pulgar en la orilla de abajo de la hoja: el menú de atrás no debe moverse. Escribe «sin cebolla» en «Nota para la cocina» y toca **Confirmar mi orden** sin cerrar el teclado. En **Pedidos** debe verse «sin cebolla».
4. Ahora el iPhone va a ser el del mesero. Ábrele el panel → **Personal** → **Usar este teléfono** → **Sí, usarlo**. Debes ver la lista de nombres. Elige uno y escribe su PIN.
5. Con la lista de mesas a la vista, sube el volumen y toca una vez la palabra **Mesas**, arriba. No pasa nada que se vea: con ese toque Safari permite que la página suene.
6. En la computadora vas a hacer de cliente en otra mesa. **Mesas** → **la última mesa** → **Regenerar código**, y sale su dirección. Usa la última: su QR de antes deja de servir, y así el de las demás sigue igual. Abre esa dirección en una ventana privada, dale entrada desde el iPhone, pide algo y confirma. El iPhone debe sonar. Apunta si lo oirías en un restaurante lleno.
7. Pon el interruptor de silencio, toca **Mesas** otra vez y pide otra cosa desde la computadora. Apunta si suena: no sé qué va a pasar, por eso la pregunta.
8. Bloquea el iPhone 5 minutos. Mientras, pide algo más desde la computadora. Desbloquéalo: en 3 segundos debe verse lo nuevo.
9. **Escríbeme** «P1 listo», con cuál iPhone es, si suena, si se oiría con ruido y si suena en silencio. Si algo no salió: «P1 falló en el paso» y su número, con lo que viste.

### P22 · Que tu iPhone suene con la app cerrada (25 min, tu iPhone y tu computadora)

*Por qué tú:* Apple sólo manda avisos a un iPhone de verdad.

- **La parte A (la llave) y la B (el iPhone) se quedan como están.**
- **La parte C (el Android) se quita:** ya se probó con los avisos de Google de verdad.
- **El último paso queda así.** **Escríbeme** «P22 listo», con en cuántos segundos sonó, si se leía con el teléfono bloqueado y si al tocarla se abrió con tu cuenta o te pidió entrar. Si no llegó: «P22 falló», con qué decía la pantalla de avisos.

### P10 · Se retira

No hace falta instalar el complemento. Lo que ibas a buscar con él ya lo hacen los teléfonos simulados, y mejor: tocan un Safari de verdad, y el complemento no.

## 9. Lo que hay que decidir

1. **¿Publicamos v0.3.0 con las pruebas simuladas y tus 45 minutos, sin juntar cuatro aparatos?** Lo recomiendo. Lo que se pierde es ver a tres personas de verdad usarla a la vez, y eso se ve mejor en el primer restaurante.
2. **¿Retiramos el complemento (D14)?** Lo recomiendo: es muy nuevo, pide permiso para correr órdenes en la sesión y no toca un Safari de verdad (§6).
3. **¿Qué hacemos con el Android quieto?** Recomiendo que Carta, al activar los avisos en un Android, pida poner Chrome en «Sin restricciones» y diga qué pasa si no se hace: con el teléfono en la bolsa, un aviso puede tardar un cuarto de hora. Es una tarea chica y va antes de T-4.61. La alternativa es no hacer nada y contar con que alguien prenda la pantalla.
4. **¿Qué corremos antes de cada versión cuando el repositorio pase a privado (B12)?** Mientras sea público, la vuelta completa, que es gratis. Después, recomiendo la corta, y la completa sólo si la versión toca algo del teléfono. Lo que tarda y cuesta:

<!-- tabla:cifras2 -->

- **Cuánto tarda una vuelta completa:** cerca de 56 minutos por el reloj, sin que nadie la mire. Son 35 pruebas y 377 minutos de máquina.
- **Cuánto costaría con el repositorio privado (B12):** 16.68 dólares por vuelta. Hoy, nada. Los 12 dólares al mes del plan gratis no alcanzan para una, y de ahí sale también la CI de siempre.
- **La vuelta corta:** todo lo de Android y 4 pruebas de iPhone, 4.53 dólares. Casi todo el costo es de las Mac.

<!-- /tabla:cifras2 -->

## 10. Hasta dónde llega esto

- **Un simulador no es un teléfono.** Usa la memoria y el procesador de la máquina. Lo que dependa de un iPhone viejo o lleno de apps no se ve aquí.
- **El Android simulado es el de Google.** Lo que cada marca le cambia (Samsung, Xiaomi) no está probado.
- **El iPhone simulado llega a iOS 26.5.** iOS 27 ya existe y GitHub todavía no lo trae.
- **El iPhone simulado va lento.** Los tiempos medidos en él son un techo, no lo que vería una persona.
- **El corte de internet es de la red de la prueba**, no de un módem.
- **Los datos se pierden a los 14 días.** Lo que importa está en este informe y en su `.json`.
- **Una sesión no puede lanzarlo a mano:** GitHub le contesta 403. Lo lanza con una rama `agente/telefonos-…` (`pruebas/telefonos/LEEME.md`); tú sí puedes, con un botón.

## 11. Fuentes

Leídas el 26 de diciembre de 2026.

- GitHub: [máquinas](https://docs.github.com/en/actions/reference/runners/github-hosted-runners), [límites](https://docs.github.com/en/actions/reference/limits), [precios](https://docs.github.com/en/billing/reference/actions-runner-pricing), [qué incluye cada plan](https://docs.github.com/en/billing/concepts/product-billing/github-actions).
- Apple: [qué no hace el simulador](https://help.apple.com/simulator/mac/current/en.lproj/devb0244142d.html), [avisos en el simulador desde Xcode 14](https://developer.apple.com/documentation/xcode-release-notes/xcode-14-release-notes).
- Google: [cuándo se duerme un Android](https://source.android.com/docs/core/power/platform_mgmt), [qué detiene mientras duerme](https://developer.android.com/training/monitoring-device-state/doze-standby), [la cámara del emulador](https://developer.android.com/studio/run/emulator-use-camera), [el lector de códigos de Chrome](https://developer.chrome.com/docs/capabilities/shape-detection).
- El código de Chrome: [cómo entrega un aviso](https://chromium.googlesource.com/chromium/src/+/main/chrome/android/java/src/org/chromium/chrome/browser/services/gcm/ChromeGcmListenerServiceImpl.java).
- Samsung: [cómo duerme las apps](https://developer.samsung.com/mobile/app-management.html), [la lista de las que nunca se suspenden](https://www.samsung.com/us/support/answer/ANS00088422/). Xiaomi, por terceros: [dontkillmyapp.com](https://dontkillmyapp.com/xiaomi).
- WebKit: [Safari de iOS sin lector de códigos](https://bugs.webkit.org/show_bug.cgi?id=281848), [avisos aceptados que no llegan en iOS 18.7](https://bugs.webkit.org/show_bug.cgi?id=319865).
- Las de cada granja y las del complemento, junto a cada dato (§5 y §6).
