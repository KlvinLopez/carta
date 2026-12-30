# Las pruebas con teléfono, sin un teléfono en la mano

Tarea T-4.100, 26 de diciembre de 2026. Calvin preguntó si lo que hoy pide su teléfono puede hacerse solo. Aquí está lo que se probó, con su corrida y sus capturas, y lo que le queda a él.

## 1. La respuesta

**Casi todo, sí, y gratis.** GitHub presta máquinas en las que caben un iPhone simulado con Safari y un Android simulado con Chrome, los dos de verdad por dentro. Ahí corrió Carta con su menú de prueba, tocando la pantalla como una persona.

- **En el Android simulado:** la mesa completa con dos teléfonos a la vez, la nota, cambiarse de mesa, el teléfono del mesero con su sonido, el bloqueo, el wifi sin internet, la mesa quieta, el panel, la cámara y los avisos.
- **En el iPhone simulado:** la nota, el teclado, el panel, el teléfono del mesero con el bloqueo y el wifi sin internet, la mesa quieta, una mesa completa, cambiarse de mesa, el ícono y el permiso de los avisos.
- **Las pruebas llevan su control:** el mismo recorrido con Carta rota a propósito, que tiene que salir en rojo por lo que se rompió. Al principio cinco controles salían en rojo por otra cosa. Se corrigió, y ahora un control sólo cuenta si cae lo que debe. Les falta a las del ícono y los avisos del iPhone y a la de la recarga (§3).
- **De paso encontró fallas que ninguna prueba de las que ya teníamos podía ver** (§2): el teclado que tapaba las seis cifras, el fondo que se movía con una hoja abierta, el menú que quedaba en otro punto después de escribir una nota y la carta que no se volvía a pedir.

**Lo que ninguna máquina de éstas puede:** que suene o reciba un aviso un iPhone, saber si se oye en el ruido del restaurante, el interruptor de silencio, y juzgar si algo se siente bien. Que el iPhone simulado no suena se comprobó con una página que no es de Carta (§2).

<!-- tabla:cifras -->

- **Cuánto tarda una vuelta completa:** cerca de 89 minutos por el reloj, sin que nadie la mire. Son 59 pruebas y 601 minutos de máquina.
- **Cuánto costaría con el repositorio privado (B12):** 27.40 dólares por vuelta. Hoy, nada. Los 12 dólares al mes del plan gratis no alcanzan para una, y de ahí sale también la CI de siempre.
- **La vuelta corta:** todo lo de Android y 9 pruebas de iPhone, 9.17 dólares. Casi todo el costo es de las Mac.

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

Antes, la prueba esperaba sólo un minuto y mandaba el siguiente aviso, que sustituye en Google al que no ha salido. Por eso, en cuatro corridas llegaron 13 de 20 y los otros 7 contaron como «no llegó»: quiere decir que la prueba dejó de esperar, no que se perdieran. **No probado:** los 42 minutos sin forzar con ese ajuste. Se intentó dos veces y las dos falló la preparación, no la medida.

**Sin explicar: Google da por muerta una suscripción recién hecha.** Al activar los avisos, a veces contesta 410 («ya no existe») a la primera: pasó en 5 de las 13 corridas que llegaron a activar. El panel dice «No nos llegó la confirmación. Prueba otra vez.», y en las 4 que lo intentaron de nuevo entró al segundo o al tercer intento. En [una de ellas](https://github.com/KlvinLopez/carta/actions/runs/52051472384) volvió a contestar 410 a los 2 segundos de que el teléfono confirmara, ya con «Activado» en la pantalla: Carta quitó el teléfono de la lista. La persona lo sabe cuando vuelve a su panel, que le dice «Este teléfono ya no recibe avisos.» con «Activar». No se sabe si pasa en un Android de verdad. Para saberlo: al encender los avisos en staging, contar en los registros los 410 («ya_no_existe») que salgan en el primer minuto tras activar un teléfono de verdad.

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

### En el iPhone, el ícono del personal abre la portada de quien come: T-4.159 lo arregla

Puesto desde la entrada del personal, se llama «Carta» y abre `/`: Safari lee el manifiesto que trae el HTML y no vuelve a mirarlo cuando la app lo cambia. Lo arregla [T-4.159](../plan/04_Fases_y_Tareas.md), que pone el manifiesto desde JavaScript en un HTML sin ninguno. Medido antes de elegir:

| Cómo llega el manifiesto | iOS | El ícono se llama y abre | Trabajo |
|---|---|---|---|
| Como hoy: el HTML trae el de la carta y el JS cambia la dirección | 26 y 18 | «Carta», `/` | [26](https://github.com/KlvinLopez/carta/actions/runs/52729776308/job/163196561238), [18](https://github.com/KlvinLopez/carta/actions/runs/52732163631/job/163204639814) |
| El HTML ya trae el del personal | 26 y 18 | «Personal», la entrada del personal | [26](https://github.com/KlvinLopez/carta/actions/runs/52729776308/job/163196561165), [18](https://github.com/KlvinLopez/carta/actions/runs/52734235310/job/163211735762) |
| El HTML sin manifiesto y lo pone el JS | 26 y 18 | «Personal», la entrada del personal; desde una mesa, «Carta» | [26](https://github.com/KlvinLopez/carta/actions/runs/52732163631/job/163204639899), [18](https://github.com/KlvinLopez/carta/actions/runs/52734235310/job/163211735632) |

El ícono abierto sabe que corre como app, pero nace sin nada de Safari: ni la cookie del aparato ni el almacenamiento. Por eso Carta no puede saber que ese teléfono ya estaba autorizado. **En Android no pasa:** Chrome sí vuelve a leer el manifiesto, y el ícono queda «Personal» y abre su entrada ([emulador](https://github.com/KlvinLopez/carta/actions/runs/52737158505/job/163221112956)). Todo es en simuladores.

**Con el arreglo (`ecfe6c62`, todavía sin unir), medido el 30 de diciembre:**

| Desde dónde se pone el ícono | Se llama y abre | Trabajos |
|---|---|---|
| La entrada del personal, en la primera visita y en la segunda, ya con el worker | «Personal», la entrada del personal | [iOS 26](https://github.com/KlvinLopez/carta/actions/runs/52748451175/job/163259534060), [iOS 18](https://github.com/KlvinLopez/carta/actions/runs/52748451175/job/163259534022) |
| Una mesa, con Carta ya instalada en Safari | «Carta», `/` | los mismos |
| Una mesa, en la primera visita, con Safari limpio | «Carta», `/` | [iOS 26](https://github.com/KlvinLopez/carta/actions/runs/52748451175/job/163259534038), [iOS 18](https://github.com/KlvinLopez/carta/actions/runs/52748451175/job/163259533982) |
| La entrada del personal, en Android | «Personal», la entrada del personal | [emulador](https://github.com/KlvinLopez/carta/actions/runs/52748451175/job/163259165163), y [su control](https://github.com/KlvinLopez/carta/actions/runs/52748451175/job/163259165222) con el manifiesto de la carta: «Carta», `/` |

El ícono del iPhone sigue pidiendo su propio código al abrirlo.

## 3. Qué corre solo

El flujo «Teléfonos simulados» ([`.github/workflows/telefonos.yml`](../../.github/workflows/telefonos.yml)) corre con un push a una rama que empiece por `agente/telefonos-`, o a mano desde GitHub. Levanta Carta dentro de la misma máquina, con la semilla. Nunca toca staging, no lee ningún secreto y todo lo que sale en sus registros es de mentira. El disparo por rama funciona: la vuelta completa de antes de la v0.3.0 arrancó sola al empujar la rama, sin ningún commit. Cómo se usa: [`pruebas/telefonos/LEEME.md`](../../pruebas/telefonos/LEEME.md).

Se probó el código que estaba en `master` ese día: `273e53ab`, desde las 17:05 UTC `7a342b56` y desde las 18:27 `ad02ecca`. Los arreglos, en la versión que se fusionó: la nota en `103c341c` (T-4.97) y el teclado en `36dd0dcb` (T-4.104). La vuelta de antes de la v0.3.0 probó `59a65232`, y sus repeticiones, `master` con T-4.121 (`6f566c49`).

Las tablas de esta sección las escribe [`juntar.mjs`](../../pruebas/telefonos/juntar.mjs) desde los resultados de cada corrida; los datos están en [el `.json` de al lado](2026-12-26-pruebas-sin-telefono.json). Cada nombre lleva a su corrida. Las capturas se borran a los 14 días.

### Lo que comprobó

<!-- tabla:medido -->

| Prueba | Qué comprobó | ¿Bien? | Lo que midió |
|---|---|---|---|
| [iPhone · el ícono del personal, con T-4.159](https://github.com/KlvinLopez/carta/actions/runs/52748451175/job/163259534060) | sin autorizar se ve un código con su QR y ningún nombre | Sí | — |
|  | el ícono guarda la app del personal | Sí | «Personal», abre «/staff/<slug>», sin barra de Safari |
|  | en 10 segundos o menos | Sí | 3887 ms |
|  | el ícono abre la entrada del personal | Sí | pide otro código |
|  | dado de baja con la sesión abierta, vuelve solo a la pantalla del código | Sí | 1021 ms |
|  | «Usar este teléfono» lleva a los nombres sin escribir ningún código | Sí | — |
|  | en la segunda visita, con el worker, el ícono guarda la app del personal | Sí | «Personal», abre «/staff/<slug>», sin barra de Safari |
|  | desde una mesa, el ícono es el de la carta | Sí | «Carta», abre «/», sin barra de Safari |
| [iPhone · iOS 18: el ícono del personal, con T-4.159](https://github.com/KlvinLopez/carta/actions/runs/52752596128/job/163273501965)<br>Antes: [verde](https://github.com/KlvinLopez/carta/actions/runs/52748451175/job/163259534022) | sin autorizar se ve un código con su QR y ningún nombre | Sí | — |
|  | el ícono guarda la app del personal | Sí | «Personal», abre «/staff/<slug>», sin barra de Safari |
|  | en 10 segundos o menos | Sí | 3056 ms |
|  | el ícono abre la entrada del personal | Sí | pide otro código |
|  | dado de baja con la sesión abierta, vuelve solo a la pantalla del código | Sí | 662 ms |
|  | «Usar este teléfono» lleva a los nombres sin escribir ningún código | Sí | — |
|  | en la segunda visita, con el worker, el ícono guarda la app del personal | Sí | «Personal», abre «/staff/<slug>», sin barra de Safari |
|  | desde una mesa, el ícono es el de la carta | Sí | «Carta», abre «/», sin barra de Safari |
| [iPhone · el ícono desde una mesa, en la primera visita, con T-4.159](https://github.com/KlvinLopez/carta/actions/runs/52748451175/job/163259534038) | en la primera visita, desde una mesa, el ícono es el de la carta | Sí | «Carta», abre «/», sin barra de Safari |
| [iPhone · iOS 18: el ícono desde una mesa, en la primera visita, con T-4.159](https://github.com/KlvinLopez/carta/actions/runs/52748451175/job/163259533982) | en la primera visita, desde una mesa, el ícono es el de la carta | Sí | «Carta», abre «/», sin barra de Safari |
| [Android · el ícono del personal en la pantalla de inicio, con T-4.159](https://github.com/KlvinLopez/carta/actions/runs/52748451175/job/163259165163) | el ícono queda en la pantalla de inicio con el nombre «Personal» | Sí | «Personal» |
|  | el ícono abre la entrada del personal, sin la barra de Chrome | Sí | /staff/<slug> · standalone true |
| [iPhone · el teclado y las seis cifras](https://github.com/KlvinLopez/carta/actions/runs/52703279830/job/163108050862)<br>Antes: [rojo](https://github.com/KlvinLopez/carta/actions/runs/51975378027/job/160699767449), [rojo](https://github.com/KlvinLopez/carta/actions/runs/52014073891/job/160823244593), [verde](https://github.com/KlvinLopez/carta/actions/runs/52020426013/job/160843586555) | «Unirme a la mesa» abre la hoja al primer toque | Sí | 5 de 5 |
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
| [iPhone · el teclado y las seis cifras, en iOS 18](https://github.com/KlvinLopez/carta/actions/runs/52703279830/job/163108050858)<br>Antes: [rojo](https://github.com/KlvinLopez/carta/actions/runs/51975378027/job/160699767474), [verde](https://github.com/KlvinLopez/carta/actions/runs/52014073891/job/160823244550) | «Unirme a la mesa» abre la hoja al primer toque | Sí | 5 de 5 |
|  | con el teclado abierto se ven enteras las seis cifras | Sí | 5 de 5 |
|  | y «Entrar a la mesa» | Sí | 5 de 5 |
|  | que contesta al primer toque, sin deslizar ni guardar el teclado | Sí | 5 de 5 |
| [iPhone · la nota](https://github.com/KlvinLopez/carta/actions/runs/52705085458/job/163113848510)<br>Antes: [rojo](https://github.com/KlvinLopez/carta/actions/runs/51906170804/job/160480681226), [rojo](https://github.com/KlvinLopez/carta/actions/runs/51907497523/job/160485175581), [rojo](https://github.com/KlvinLopez/carta/actions/runs/51908944027/job/160489807399), [rojo](https://github.com/KlvinLopez/carta/actions/runs/51910688639/job/160495351427), [rojo](https://github.com/KlvinLopez/carta/actions/runs/51911597465/job/160498134852), [rojo](https://github.com/KlvinLopez/carta/actions/runs/51912549470/job/160501278910), [verde](https://github.com/KlvinLopez/carta/actions/runs/51913761422/job/160505089808), [rojo](https://github.com/KlvinLopez/carta/actions/runs/52014073891/job/160823244562), [rojo](https://github.com/KlvinLopez/carta/actions/runs/52020426013/job/160843586632), [rojo](https://github.com/KlvinLopez/carta/actions/runs/52025107227/job/160858465859), [verde](https://github.com/KlvinLopez/carta/actions/runs/52031627830/job/160879496532) | al salir la ronda, «Pedir otra vez» queda a la vista | Sí | 10 de 10 |
|  | cerrando antes el teclado (control), la nota llega | Sí | 5 de 5 |
|  | sin cerrar el teclado, la nota llega | Sí | 5 de 5 |
| [iPhone · la nota, con el arreglo de T-4.97](https://github.com/KlvinLopez/carta/actions/runs/51980743423/job/160716726967)<br>Antes: [rojo](https://github.com/KlvinLopez/carta/actions/runs/51905782035/job/160479429467), [rojo](https://github.com/KlvinLopez/carta/actions/runs/51906170804/job/160480681195), [rojo](https://github.com/KlvinLopez/carta/actions/runs/51907497523/job/160485175571), [rojo](https://github.com/KlvinLopez/carta/actions/runs/51908944027/job/160489807453), [rojo](https://github.com/KlvinLopez/carta/actions/runs/51910688639/job/160495351442), [rojo](https://github.com/KlvinLopez/carta/actions/runs/51911597465/job/160498134851), [rojo](https://github.com/KlvinLopez/carta/actions/runs/51912549470/job/160501278889), [verde](https://github.com/KlvinLopez/carta/actions/runs/51913761422/job/160505089788) | **El trabajo acabó en rojo sin una comprobación en rojo** | — | — |
|  | cerrando antes el teclado (control), la nota llega | Sí | 5 de 5 |
|  | sin cerrar el teclado, la nota llega | Sí | 5 de 5 |
| [iPhone · la nota, con el arreglo de T-4.97, en iOS 18](https://github.com/KlvinLopez/carta/actions/runs/51980743423/job/160716727042) | **El trabajo acabó en rojo sin una comprobación en rojo** | — | — |
|  | cerrando antes el teclado (control), la nota llega | Sí | 5 de 5 |
|  | sin cerrar el teclado, la nota llega | Sí | 5 de 5 |
| [iPhone · la nota corregida con la red lenta, con el arreglo de T-4.97](https://github.com/KlvinLopez/carta/actions/runs/51987834201/job/160739352893)<br>Antes: [rojo](https://github.com/KlvinLopez/carta/actions/runs/51982912827/job/160723656508), [rojo](https://github.com/KlvinLopez/carta/actions/runs/51984710910/job/160729345357) | con la red lenta, escrita, borrada y vuelta a escribir antes de confirmar: llega la del campo | Sí | 5 de 5 |
|  | con la red lenta, corregida después de tocar «Confirmar»: llega la del campo | Sí | 5 de 5 |
| [iPhone · la nota corregida con la red lenta, con el arreglo de T-4.97, en iOS 18](https://github.com/KlvinLopez/carta/actions/runs/51987834201/job/160739352876)<br>Antes: [rojo](https://github.com/KlvinLopez/carta/actions/runs/51982912827/job/160723656531), [rojo](https://github.com/KlvinLopez/carta/actions/runs/51984710910/job/160729345260) | con la red lenta, escrita, borrada y vuelta a escribir antes de confirmar: llega la del campo | Sí | 5 de 5 |
|  | con la red lenta, corregida después de tocar «Confirmar»: llega la del campo | Sí | 5 de 5 |
| [iPhone · la nota, en iOS 18](https://github.com/KlvinLopez/carta/actions/runs/52707868802/job/163122936068)<br>Antes: [rojo](https://github.com/KlvinLopez/carta/actions/runs/51913145956/job/160503142903), [verde](https://github.com/KlvinLopez/carta/actions/runs/51914872136/job/160508617093), [rojo](https://github.com/KlvinLopez/carta/actions/runs/52014073891/job/160823244558), [verde](https://github.com/KlvinLopez/carta/actions/runs/52020426013/job/160843586560) | al salir la ronda, «Pedir otra vez» queda a la vista | Sí | 10 de 10 |
|  | cerrando antes el teclado (control), la nota llega | Sí | 5 de 5 |
|  | sin cerrar el teclado, la nota llega | Sí | 5 de 5 |
| [iPhone · deslizar una hoja abierta](https://github.com/KlvinLopez/carta/actions/runs/52713562139/job/163141889055)<br>Antes: [rojo](https://github.com/KlvinLopez/carta/actions/runs/51983003346/job/160723895576), [rojo](https://github.com/KlvinLopez/carta/actions/runs/51984590685/job/160728932501), [rojo](https://github.com/KlvinLopez/carta/actions/runs/52014073891/job/160823244510), [verde](https://github.com/KlvinLopez/carta/actions/runs/52020426013/job/160843586536), [rojo](https://github.com/KlvinLopez/carta/actions/runs/52707868802/job/163122935946) | las otras 29 | Sí | la lista de cada una, en el `.json` |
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
| [iPhone · deslizar una hoja que no es de Carta, en iOS 18](https://github.com/KlvinLopez/carta/actions/runs/51985854657/job/160732934582)<br>Antes: [verde](https://github.com/KlvinLopez/carta/actions/runs/51984590685/job/160728932460) | como Carta (el cuerpo sin desborde, con el recorte en html) · el encabezado: lo de atrás no se mueve | **No** | 0 de 3 (se movió 92, 92, 92) |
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
| [iPhone · deslizar una hoja abierta, en iOS 18](https://github.com/KlvinLopez/carta/actions/runs/52713562139/job/163141889063)<br>Antes: [rojo](https://github.com/KlvinLopez/carta/actions/runs/51983003346/job/160723895599), [rojo](https://github.com/KlvinLopez/carta/actions/runs/52014073891/job/160823244553), [verde](https://github.com/KlvinLopez/carta/actions/runs/52020426013/job/160843586484), [rojo](https://github.com/KlvinLopez/carta/actions/runs/52707868802/job/163122935988) | las otras 29 | Sí | la lista de cada una, en el `.json` |
| [iPhone · el toque en «Unirme a la mesa», veinte veces](https://github.com/KlvinLopez/carta/actions/runs/52020426013/job/160843586583) | al unirse a los 3 s de pedida la página, cuenta el primer toque | Sí | 10 de 10 |
|  | al unirse a los 10 s de pedida la página, cuenta el primer toque | Sí | 10 de 10 |
|  | cada `click` que llega a la página saca su petición | Sí | 20 de 20 |
| [iPhone · el toque en «Unirme a la mesa», veinte veces, en iOS 18](https://github.com/KlvinLopez/carta/actions/runs/52020426013/job/160843586566) | al unirse a los 3 s de pedida la página, cuenta el primer toque | Sí | 10 de 10 |
|  | al unirse a los 10 s de pedida la página, cuenta el primer toque | **No** | 9 de 10 |
|  | cada `click` que llega a la página saca su petición | **No** | 19 de 20 |
| [iPhone · control: veinte toques en una página que no es de Carta](https://github.com/KlvinLopez/carta/actions/runs/52023667276/job/160853928191) | **No comprobó nada** | — | el trabajo acabó en verde |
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
| [iPhone · el ícono del personal y «Usar este teléfono»](https://github.com/KlvinLopez/carta/actions/runs/52741805992/job/163237165153)<br>Antes: [rojo](https://github.com/KlvinLopez/carta/actions/runs/51911289309/job/160497203789), [rojo](https://github.com/KlvinLopez/carta/actions/runs/51913145956/job/160503142894), [rojo](https://github.com/KlvinLopez/carta/actions/runs/51916348555/job/160513342876), [verde](https://github.com/KlvinLopez/carta/actions/runs/51975378027/job/160699767493), [rojo](https://github.com/KlvinLopez/carta/actions/runs/52014073891/job/160823244555), [verde](https://github.com/KlvinLopez/carta/actions/runs/52020426013/job/160843586504), [verde](https://github.com/KlvinLopez/carta/actions/runs/52722213729/job/163171080871), [rojo](https://github.com/KlvinLopez/carta/actions/runs/52724958377/job/163180406749), [rojo](https://github.com/KlvinLopez/carta/actions/runs/52735880969/job/163217375047), [rojo](https://github.com/KlvinLopez/carta/actions/runs/52737988915/job/163224377215) | sin autorizar se ve un código con su QR y ningún nombre | Sí | — |
|  | el ícono guarda la app del personal | **No** | «Carta», abre «/», sin barra de Safari |
|  | en 10 segundos o menos | Sí | 2998 ms |
|  | el ícono abre la entrada del personal | **No** | otra cosa: C Carta Escanea el QR de tu mesa para ver el menú y pedir con quienes te acompañan. Sin cuentas, sin instalar nada. |
|  | dado de baja con la sesión abierta, vuelve solo a la pantalla del código | Sí | 470 ms |
|  | «Usar este teléfono» lleva a los nombres sin escribir ningún código | Sí | — |
|  | en la segunda visita, con el worker, el ícono guarda la app del personal | **No** | «Carta», abre «/», sin barra de Safari |
|  | desde una mesa, el ícono es el de la carta | Sí | «Carta», abre «/», sin barra de Safari |
| [iPhone · temporal: el ícono del personal, con el arreglo simulado](https://github.com/KlvinLopez/carta/actions/runs/52735880969/job/163217375050) | sin autorizar se ve un código con su QR y ningún nombre | Sí | — |
|  | el ícono guarda la app del personal | Sí | «Personal», abre «/staff/<slug>», sin barra de Safari |
|  | en 10 segundos o menos | Sí | 2951 ms |
|  | el ícono abre la entrada del personal | Sí | pide otro código |
|  | dado de baja con la sesión abierta, vuelve solo a la pantalla del código | Sí | 634 ms |
|  | «Usar este teléfono» lleva a los nombres sin escribir ningún código | Sí | — |
|  | desde una mesa, el ícono es el de la carta | Sí | «Carta», abre «/», sin barra de Safari |
| [iPhone · una mesa, y el mesero en un navegador](https://github.com/KlvinLopez/carta/actions/runs/52731614732/job/163202832733)<br>Antes: [rojo](https://github.com/KlvinLopez/carta/actions/runs/51913761422/job/160505089797), [rojo](https://github.com/KlvinLopez/carta/actions/runs/51916138204/job/160512649538), [rojo](https://github.com/KlvinLopez/carta/actions/runs/51975378027/job/160699767453), [rojo](https://github.com/KlvinLopez/carta/actions/runs/51978259929/job/160710437016), [rojo](https://github.com/KlvinLopez/carta/actions/runs/51980914517/job/160717233710), [rojo](https://github.com/KlvinLopez/carta/actions/runs/51989637613/job/160745035764), [verde](https://github.com/KlvinLopez/carta/actions/runs/51992590994/job/160754391215), [verde](https://github.com/KlvinLopez/carta/actions/runs/52014073891/job/160823244565), [rojo](https://github.com/KlvinLopez/carta/actions/runs/52722213729/job/163171080830) | las tres cuentas quedaron pagadas y la mesa, libre | Sí | — |
|  | lo que agrega otro se ve en 1 segundo o menos | Sí | 0.19 s · 0.08 s · 0.18 s · 0.16 s · 0.07 s |
|  | el mesero ve la comanda en 1 segundo o menos | Sí | 0.99 s · 0.41 s · 0.57 s · 0.88 s · 0.36 s |
|  | el comensal ve que su ronda está en cocina en 1 segundo o menos | Sí | 0.26 s · 0.19 s · 0.22 s · 0.18 s · 0.08 s |
|  | la tarjeta de la mesa dijo cada fase | Sí | Ordenando · 1 de 3 listos: 390 ms · Pagando: 473 ms · Por limpiar: 133 ms · Libre: 0 ms |
| [iPhone · una mesa, con el producto de master (1 de 3)](https://github.com/KlvinLopez/carta/actions/runs/52726902412/job/163186910305) | las tres cuentas quedaron pagadas y la mesa, libre | Sí | — |
|  | lo que agrega otro se ve en 1 segundo o menos | Sí | 0.09 s · 0.07 s · 0.07 s · 0.07 s · 0.09 s |
|  | el mesero ve la comanda en 1 segundo o menos | Sí | 0.37 s · 0.23 s · 0.23 s · 0.19 s · 0.53 s |
|  | el comensal ve que su ronda está en cocina en 1 segundo o menos | Sí | 0.10 s · 0.15 s · 0.09 s · 0.09 s · 0.09 s |
|  | la tarjeta de la mesa dijo cada fase | Sí | Ordenando · 1 de 3 listos: 163 ms · Pagando: 130 ms · Por limpiar: 0 ms · Libre: 0 ms |
| [iPhone · una mesa, con el producto de master (2 de 3)](https://github.com/KlvinLopez/carta/actions/runs/52727313116/job/163188315554) | las tres cuentas quedaron pagadas y la mesa, libre | Sí | — |
|  | lo que agrega otro se ve en 1 segundo o menos | Sí | 0.08 s · 0.08 s · 0.03 s · 0.04 s · 0.12 s |
|  | el mesero ve la comanda en 1 segundo o menos | Sí | 0.41 s · 0.19 s · 0.31 s · 0.25 s · 0.26 s |
|  | el comensal ve que su ronda está en cocina en 1 segundo o menos | Sí | 0.08 s · 0.11 s · 0.08 s · 0.08 s · 0.06 s |
|  | la tarjeta de la mesa dijo cada fase | Sí | Ordenando · 1 de 3 listos: 18 ms · Pagando: 70 ms · Por limpiar: 0 ms · Libre: 0 ms |
| [iPhone · una mesa, con el producto de master (3 de 3)](https://github.com/KlvinLopez/carta/actions/runs/52729444580/job/163195430634) | las tres cuentas quedaron pagadas y la mesa, libre | Sí | — |
|  | lo que agrega otro se ve en 1 segundo o menos | Sí | 0.17 s · 0.17 s · 0.15 s · 0.16 s · 0.10 s |
|  | el mesero ve la comanda en 1 segundo o menos | Sí | 0.39 s · 0.21 s · 0.62 s · 0.30 s · 0.23 s |
|  | el comensal ve que su ronda está en cocina en 1 segundo o menos | Sí | 0.08 s · 0.09 s · 0.15 s · 0.10 s · 0.07 s |
|  | la tarjeta de la mesa dijo cada fase | Sí | Ordenando · 1 de 3 listos: 70 ms · Pagando: 140 ms · Por limpiar: 139 ms · Libre: 0 ms |
| [iPhone · una mesa, con la rama de prueba 440df260 (1 de 3)](https://github.com/KlvinLopez/carta/actions/runs/52737510383/job/163222746588)<br>Antes: [rojo](https://github.com/KlvinLopez/carta/actions/runs/52734866014/job/163213753295) | las tres cuentas quedaron pagadas y la mesa, libre | Sí | — |
|  | lo que agrega otro se ve en 1 segundo o menos | Sí | 0.08 s · 0.04 s · 0.07 s · 0.05 s · 0.06 s |
|  | el mesero ve la comanda en 1 segundo o menos | Sí | 0.25 s · 0.42 s · 0.28 s · 0.28 s · 0.40 s |
|  | el comensal ve que su ronda está en cocina en 1 segundo o menos | Sí | 0.07 s · 0.06 s · 0.08 s · 0.05 s · 0.13 s |
|  | la tarjeta de la mesa dijo cada fase | Sí | Ordenando · 1 de 3 listos: 0 ms · Pagando: 32 ms · Por limpiar: 129 ms · Libre: 0 ms |
| [iPhone · una mesa, con la rama de prueba 440df260 (2 de 3)](https://github.com/KlvinLopez/carta/actions/runs/52734866014/job/163213753285) | las tres cuentas quedaron pagadas y la mesa, libre | Sí | — |
|  | lo que agrega otro se ve en 1 segundo o menos | Sí | 0.06 s · 0.06 s · 0.13 s · 0.14 s · 0.05 s |
|  | el mesero ve la comanda en 1 segundo o menos | Sí | 0.47 s · 0.23 s · 0.23 s · 0.28 s · 0.28 s |
|  | el comensal ve que su ronda está en cocina en 1 segundo o menos | Sí | 0.10 s · 0.10 s · 0.07 s · 0.04 s · 0.07 s |
|  | la tarjeta de la mesa dijo cada fase | Sí | Ordenando · 1 de 3 listos: 133 ms · Pagando: 450 ms · Por limpiar: 0 ms · Libre: 0 ms |
| [iPhone · una mesa, con la rama de prueba 440df260 (3 de 3)](https://github.com/KlvinLopez/carta/actions/runs/52737510383/job/163222746496) | las tres cuentas quedaron pagadas y la mesa, libre | Sí | — |
|  | lo que agrega otro se ve en 1 segundo o menos | Sí | 0.15 s · 0.21 s · 0.05 s · 0.19 s · 0.08 s |
|  | el mesero ve la comanda en 1 segundo o menos | Sí | 0.22 s · 0.28 s · 0.40 s · 0.94 s · 0.61 s |
|  | el comensal ve que su ronda está en cocina en 1 segundo o menos | Sí | 0.27 s · 0.11 s · 0.15 s · 0.19 s · 0.23 s |
|  | la tarjeta de la mesa dijo cada fase | Sí | Ordenando · 1 de 3 listos: 124 ms · Pagando: 350 ms · Por limpiar: 93 ms · Libre: 0 ms |
| [iPhone · el panel del dueño](https://github.com/KlvinLopez/carta/actions/runs/52722213729/job/163171080794)<br>Antes: [rojo](https://github.com/KlvinLopez/carta/actions/runs/51906493951/job/160481736132), [rojo](https://github.com/KlvinLopez/carta/actions/runs/51908402916/job/160488075703), [rojo](https://github.com/KlvinLopez/carta/actions/runs/51911289309/job/160497203785), [rojo](https://github.com/KlvinLopez/carta/actions/runs/51912549470/job/160501278922), [rojo](https://github.com/KlvinLopez/carta/actions/runs/51914286462/job/160506744056), [rojo](https://github.com/KlvinLopez/carta/actions/runs/51975378027/job/160699767514), [verde](https://github.com/KlvinLopez/carta/actions/runs/51977111015/job/160705202654), [verde](https://github.com/KlvinLopez/carta/actions/runs/52014073891/job/160823244607) | la dirección de antes lleva al panel en la suya | Sí | https://panel.carta.test:8443/admin/acceso |
|  | y dice que tu panel estrena dirección | Sí | — |
|  | entró a su menú con el enlace del correo | Sí | — |
|  | el panel dice que se copió | Sí | — |
|  | lo copiado es la dirección de la carta | Sí | https://carta.test:8443/staff/la-ceiba |
|  | Safari dice que no lee códigos con la cámara | Sí | — |
|  | y no ofrece un botón que no serviría | Sí | — |
|  | el código se escribe con el teclado | Sí | — |
|  | la comanda aparece sola en Pedidos en 1 segundo o menos | Sí | 0.39 s · 0.08 s · 0.10 s · 0.04 s · 0.05 s |
| [iPhone · cambiarse de mesa](https://github.com/KlvinLopez/carta/actions/runs/52724958377/job/163180406699)<br>Antes: [rojo](https://github.com/KlvinLopez/carta/actions/runs/51911289309/job/160497203876), [rojo](https://github.com/KlvinLopez/carta/actions/runs/51913145956/job/160503142857), [verde](https://github.com/KlvinLopez/carta/actions/runs/51914872136/job/160508617094), [verde](https://github.com/KlvinLopez/carta/actions/runs/52014073891/job/160823244557), [verde](https://github.com/KlvinLopez/carta/actions/runs/52028740834/job/160869993863) | dice en qué mesa estás y ofrece quedarte | Sí | sentado en la 1 |
|  | «Cambiarme a esta mesa» lo cambió 5 de 5 veces | Sí | 5 de 5; ahora está en la 6 |
|  | con algo pedido no ofrece cambiarse, dice por qué y te deja donde estabas | Sí | sentado en la 6 |
|  | «Seguir en la mesa» lo regresa a la suya | Sí | — |
| [iPhone · el teléfono del mesero](https://github.com/KlvinLopez/carta/actions/runs/52737988915/job/163224377270)<br>Antes: [rojo](https://github.com/KlvinLopez/carta/actions/runs/51905782035/job/160479429734), [rojo](https://github.com/KlvinLopez/carta/actions/runs/51906170804/job/160480681230), [rojo](https://github.com/KlvinLopez/carta/actions/runs/51906493951/job/160481736156), [rojo](https://github.com/KlvinLopez/carta/actions/runs/51908402916/job/160488075708), [rojo](https://github.com/KlvinLopez/carta/actions/runs/51975378027/job/160699767607), [rojo](https://github.com/KlvinLopez/carta/actions/runs/51979461587/job/160712680738), [verde](https://github.com/KlvinLopez/carta/actions/runs/51981827521/job/160720130003), [verde](https://github.com/KlvinLopez/carta/actions/runs/52014073891/job/160823244576) | sin autorizar se ve un código y ningún nombre | Sí | — |
|  | la comanda se ve en 1 segundo o menos | Sí | 0.20 s · 0.32 s · 0.51 s · 0.42 s · 0.01 s |
|  | tras el bloqueo (20, 20, 20, 20, 300 s) está al día en 3 segundos o menos | Sí | 0.00 s · 0.72 s · 0.00 s · 0.00 s · 0.74 s |
|  | dice «Sin conexión. Reintentando…» en un minuto o menos | Sí | 56.52 s · 18.82 s · 18.78 s |
|  | al volver, la comanda aparece sola en unos 10 segundos | Sí | 5.79 s · 5.96 s · 5.76 s |
|  | dado de baja, vuelve solo a la pantalla del código | Sí | 4.01 s · 0.08 s · 0.09 s · 0.19 s · 0.04 s |
|  | aprobado, pasa solo a los nombres en 10 segundos o menos | Sí | 4.58 s · 4.40 s · 4.66 s · 4.63 s · 4.67 s · 4.64 s |
|  | y suena una sola vez, en 1 segundo o menos | No probado | este iPhone simulado no saca ningún sonido, tampoco el de una página cualquiera |
|  | y suena al volver | No probado | este iPhone simulado no saca ningún sonido, tampoco el de una página cualquiera |
| [iPhone · una mesa sin movimiento](https://github.com/KlvinLopez/carta/actions/runs/52740153875/job/163231587436)<br>Antes: [rojo](https://github.com/KlvinLopez/carta/actions/runs/51975378027/job/160699767571), [rojo](https://github.com/KlvinLopez/carta/actions/runs/51979461587/job/160712680729), [verde](https://github.com/KlvinLopez/carta/actions/runs/51989637613/job/160745035759), [verde](https://github.com/KlvinLopez/carta/actions/runs/52014073891/job/160823244660) | sin autorizar se ve un código y ningún nombre | Sí | — |
|  | la mesa quieta sale arriba entre los 3 minutos y los 3 y medio | Sí | 3:25 |
|  | «Todo bien» quita la fila | Sí | — |
|  | si llegó a los 3 minutos con el teléfono bloqueado, al desbloquear la fila se ve | Sí | 2.2 s |
|  | aprobado, pasa solo a los nombres en 10 segundos o menos | Sí | 3.97 s |
|  | la mesa quieta suena una sola vez | No probado | este iPhone simulado no saca ningún sonido, tampoco el de una página cualquiera |
|  | y no suena | No probado | este iPhone simulado no saca ningún sonido, tampoco el de una página cualquiera |
| [iPhone · Carta Avisos y su ícono](https://github.com/KlvinLopez/carta/actions/runs/52692936253/job/163074236620)<br>Antes: [rojo](https://github.com/KlvinLopez/carta/actions/runs/51906170804/job/160480680993), [rojo](https://github.com/KlvinLopez/carta/actions/runs/51906493951/job/160481736185), [rojo](https://github.com/KlvinLopez/carta/actions/runs/51908402916/job/160488075680), [rojo](https://github.com/KlvinLopez/carta/actions/runs/51910000737/job/160493108706), [rojo](https://github.com/KlvinLopez/carta/actions/runs/51911597465/job/160498134863), [verde](https://github.com/KlvinLopez/carta/actions/runs/51975378027/job/160699767626), [verde](https://github.com/KlvinLopez/carta/actions/runs/52014073891/job/160823244656) | el ícono quedó en la pantalla de inicio y abre la app con «Activar» | Sí | — |
|  | Carta lo dice en vez de quedarse callada | Sí | — |
|  | no hay dirección de push, y es porque esta Mac es virtual: Apple no le da certificado al simulador | Sí | 529 intentos rechazados en un minuto |
| [iPhone · el toque pegado en «Mi orden»](https://github.com/KlvinLopez/carta/actions/runs/52698359461/job/163091952778)<br>Antes: [verde](https://github.com/KlvinLopez/carta/actions/runs/52667504485/job/162990942832) | un toque pegado a lo que se pidió, que acaba de llegar, no hace nada | Sí | 300 ms sin efecto · 190 ms sin efecto · 197 ms sin efecto |
|  | y el botón no se queda muerto: pasados los 600 ms contesta | Sí | 1660 ms cerró · 1616 ms cerró |
| [Android · el toque pegado en «Mi orden»](https://github.com/KlvinLopez/carta/actions/runs/52752360585/job/163272321932)<br>Antes: [verde](https://github.com/KlvinLopez/carta/actions/runs/52667504485/job/162990596579), [verde](https://github.com/KlvinLopez/carta/actions/runs/52670988054/job/163002094932), [verde](https://github.com/KlvinLopez/carta/actions/runs/52688563097/job/163059614138) | un toque pegado a lo que se pidió, que acaba de llegar, no hace nada | Sí | 201 ms sin efecto · 126 ms sin efecto · 255 ms sin efecto |
|  | y el botón no se queda muerto: pasados los 600 ms contesta | Sí | 1478 ms cerró · 1465 ms cerró |
| [iPhone · el teclado, con los renglones legales que llegan tarde](https://github.com/KlvinLopez/carta/actions/runs/52701372975/job/163101744868)<br>Antes: [verde](https://github.com/KlvinLopez/carta/actions/runs/52668212971/job/162993196133) | «Unirme a la mesa» abre la hoja al primer toque | Sí | 5 de 5 |
|  | los renglones legales llegan con el teclado ya abierto | Sí | 5 de 5 |
|  | con el teclado abierto se ven enteras las seis cifras | Sí | 5 de 5 |
|  | y «Entrar a la mesa» | Sí | 5 de 5 |
|  | que contesta al primer toque, sin deslizar ni guardar el teclado | Sí | 5 de 5 |
| [iPhone · iOS 18: el teclado, con los renglones legales](https://github.com/KlvinLopez/carta/actions/runs/52701372975/job/163101744519)<br>Antes: [verde](https://github.com/KlvinLopez/carta/actions/runs/52668212971/job/162993196154) | «Unirme a la mesa» abre la hoja al primer toque | Sí | 5 de 5 |
|  | los renglones legales llegan con el teclado ya abierto | Sí | 5 de 5 |
|  | con el teclado abierto se ven enteras las seis cifras | Sí | 5 de 5 |
|  | y «Entrar a la mesa» | Sí | 5 de 5 |
|  | que contesta al primer toque, sin deslizar ni guardar el teclado | Sí | 5 de 5 |
| [iPhone · iPhone chico: el teclado, con los renglones legales](https://github.com/KlvinLopez/carta/actions/runs/52701372975/job/163101744352)<br>Antes: [verde](https://github.com/KlvinLopez/carta/actions/runs/52670879917/job/163002047004) | «Unirme a la mesa» abre la hoja al primer toque | Sí | 5 de 5 |
|  | los renglones legales llegan con el teclado ya abierto | Sí | 5 de 5 |
|  | con el teclado abierto se ven enteras las seis cifras | Sí | 5 de 5 |
|  | y «Entrar a la mesa» | Sí | 5 de 5 |
|  | que contesta al primer toque, sin deslizar ni guardar el teclado | Sí | 5 de 5 |
| [iPhone · el pedido que entra mientras el dedo desliza](https://github.com/KlvinLopez/carta/actions/runs/52688563097/job/163059879111)<br>Antes: [rojo](https://github.com/KlvinLopez/carta/actions/runs/52670792684/job/163001733857), [rojo](https://github.com/KlvinLopez/carta/actions/runs/52672843303/job/163008361677), [rojo](https://github.com/KlvinLopez/carta/actions/runs/52676930159/job/163021815378), [verde](https://github.com/KlvinLopez/carta/actions/runs/52680206793/job/163032586801) | sin autorizar se ve un código y ningún nombre | Sí | — |
|  | los pedidos llegan con la lista todavía moviéndose | Sí | sin pedidos se mueve 3371 ms; a los 1577 ms · a los 1003 ms · a los 752 ms |
|  | con la lista quieta, ni «Atender» ni lo que se lee se mueven más de 2 px | Sí | «Atender» 0 px y lo leído 0 px; la página creció 410 px |
|  | un toque donde estaba «Atender», justo cuando entra otro pedido de la mesa, no atiende nada | Sí | «Atender» se movió -326 px (la página creció 326 px) y en su sitio quedó «Atender» del pedido 2; 434 ms sin efecto · 286 ms sin efecto |
|  | y pasados los 600 ms, el mismo toque sí atiende | Sí | 2048 ms atendió |
|  | aprobado, pasa solo a los nombres en 10 segundos o menos | Sí | 7.68 s |
|  | lo que se leía no salta: acaba a menos de media comanda de donde habría acabado sin los pedidos | Medido, sin juzgar | sin pedidos subió 744 · 542 · 766 · 829 · 765 px; con ellos 1082 px · 677 px · 526 px; entre medianas, 88 px de 173. Límite conocido de T-4.128 en iPhone: un pedido para la lista que se desliza. De referencia: siguió 2 a 47 px de 20 a 268 en iOS 26 y 7 a 74 de 105 a 407 en iOS 18 |
|  | lo que entra no para la lista: sigue al menos la mitad de lo que le faltaba sin los pedidos | Medido, sin juzgar | a los 1577 ms siguió 369 px de 171 · a los 1003 ms siguió 9 px de 506 · a los 752 ms siguió 15 px de 606. Límite conocido de T-4.128 en iPhone: un pedido para la lista que se desliza. De referencia: siguió 2 a 47 px de 20 a 268 en iOS 26 y 7 a 74 de 105 a 407 en iOS 18 |
|  | con el dedo puesto entra un pedido y lo que está debajo sigue al dedo | Medido, sin juzgar | se fue 388 · 326 px. Límite conocido de T-4.128 en iPhone: con el dedo puesto la compensación no hace nada. De referencia: se fue 389 px en iOS 26 y 407 en iOS 18 |
| [iPhone · iOS 18: el pedido que entra mientras el dedo desliza](https://github.com/KlvinLopez/carta/actions/runs/52692936253/job/163074236669)<br>Antes: [rojo](https://github.com/KlvinLopez/carta/actions/runs/52670792684/job/163001733819), [rojo](https://github.com/KlvinLopez/carta/actions/runs/52672843303/job/163008361729), [rojo](https://github.com/KlvinLopez/carta/actions/runs/52676930159/job/163021815391), [rojo](https://github.com/KlvinLopez/carta/actions/runs/52680206793/job/163032586750), [verde](https://github.com/KlvinLopez/carta/actions/runs/52683070990/job/163042032821), [rojo](https://github.com/KlvinLopez/carta/actions/runs/52688563097/job/163059879058) | sin autorizar se ve un código y ningún nombre | Sí | — |
|  | los pedidos llegan con la lista todavía moviéndose | Sí | sin pedidos se mueve 2422 ms; a los -77 ms · a los 1282 ms · a los 1460 ms · a los 1987 ms · a los 1890 ms |
|  | con la lista quieta, ni «Atender» ni lo que se lee se mueven más de 2 px | Sí | «Atender» 0 px y lo leído 0 px; la página creció 428 px |
|  | un toque donde estaba «Atender», justo cuando entra otro pedido de la mesa, no atiende nada | Sí | «Atender» se movió -408 px (la página creció 408 px) y en su sitio quedó «Cerrar todas las cuentas» del pedido –; 377 ms sin efecto · 391 ms sin efecto |
|  | y pasados los 600 ms, el mismo toque sí atiende | Sí | 873 ms atendió |
|  | aprobado, pasa solo a los nombres en 10 segundos o menos | Sí | 4.30 s |
|  | lo que se leía no salta: acaba a menos de media comanda de donde habría acabado sin los pedidos | Medido, sin juzgar | sin pedidos subió 792 · 729 · 750 · 750 · 750 px; con ellos 953 px · 499 px · 551 px · 487 px · 424 px; entre medianas, 251 px de 182. Límite conocido de T-4.128 en iPhone: un pedido para la lista que se desliza. De referencia: siguió 2 a 47 px de 20 a 268 en iOS 26 y 7 a 74 de 105 a 407 en iOS 18 |
|  | lo que entra no para la lista: sigue al menos la mitad de lo que le faltaba sin los pedidos | Medido, sin juzgar | no se puede medir: sólo 1 vueltas entraron con 60 px o más por recorrer. Límite conocido de T-4.128 en iPhone: un pedido para la lista que se desliza. De referencia: siguió 2 a 47 px de 20 a 268 en iOS 26 y 7 a 74 de 105 a 407 en iOS 18 |
|  | con el dedo puesto entra un pedido y lo que está debajo sigue al dedo | Medido, sin juzgar | se fue 346 px. Límite conocido de T-4.128 en iPhone: con el dedo puesto la compensación no hace nada. De referencia: se fue 389 px en iOS 26 y 407 en iOS 18 |
| [Android · el pedido que entra mientras el dedo desliza](https://github.com/KlvinLopez/carta/actions/runs/52748451175/job/163259165099)<br>Antes: [rojo](https://github.com/KlvinLopez/carta/actions/runs/52670792684/job/163001415070), [rojo](https://github.com/KlvinLopez/carta/actions/runs/52672843303/job/163008088306), [rojo](https://github.com/KlvinLopez/carta/actions/runs/52673829180/job/163011288316), [rojo](https://github.com/KlvinLopez/carta/actions/runs/52676930159/job/163021487233), [rojo](https://github.com/KlvinLopez/carta/actions/runs/52680206793/job/163032269463), [verde](https://github.com/KlvinLopez/carta/actions/runs/52683070990/job/163041725373), [verde](https://github.com/KlvinLopez/carta/actions/runs/52688563097/job/163059614154) | sin autorizar se ve un código y ningún nombre | Sí | — |
|  | los pedidos llegan con la lista todavía moviéndose | Sí | sin pedidos se mueve 696 ms; a los 56 ms · a los 61 ms · a los 71 ms |
|  | lo que se leía no salta: acaba a menos de media comanda de donde habría acabado sin los pedidos | Sí | sin pedidos subió 302.1 · 375.2 · 385.9 · 371 · 378.6 px; con ellos 372.6 px · 392.1 px · 381 px; entre medianas, 6 px de 207 |
|  | lo que entra no para la lista: sigue al menos la mitad de lo que le faltaba sin los pedidos | Sí | a los 56 ms siguió 315 px de 335 · a los 61 ms siguió 333 px de 335 · a los 71 ms siguió 306 px de 325 |
|  | con el dedo puesto entra un pedido y lo que está debajo sigue al dedo | Sí | se separó -2 · 2 · -1 px |
|  | con la lista quieta, ni «Atender» ni lo que se lee se mueven más de 2 px | Sí | «Atender» 0 px y lo leído 0.1 px; la página creció 413 px |
|  | un toque donde estaba «Atender», justo cuando entra otro pedido de la mesa, no atiende nada | Sí | «Atender» se movió -326.9 px (la página creció 327 px) y en su sitio quedó «Atender» del pedido 2; 81 ms sin efecto · 201 ms sin efecto |
|  | y pasados los 600 ms, el mismo toque sí atiende | Sí | 1215 ms atendió |
|  | aprobado, pasa solo a los nombres en 10 segundos o menos | Sí | 3.48 s |
| [iPhone · recargar tras unirse con el QR del mesero](https://github.com/KlvinLopez/carta/actions/runs/52695170151/job/163081665632)<br>Antes: [rojo](https://github.com/KlvinLopez/carta/actions/runs/52672843303/job/163008361736), [rojo](https://github.com/KlvinLopez/carta/actions/runs/52676930159/job/163021815462) | quien se unió con el QR del mesero recarga y sigue en su mesa | Sí | en la mesa 1 (/m/mesa/menu) |
|  | y al cargar /m/mesa de nuevo sigue en su mesa | Sí | en la mesa 1 (/m/mesa) |
|  | y «Seguir en la mesa» tras escanear otra lo regresa a la suya | Sí | en la mesa 1 (/m/mesa) |
|  | con las seis cifras, recargar deja a la persona en su mesa | Sí | en la mesa 2 (/m/<codigo>/menu) |
|  | y con las seis cifras, cargar /m/mesa de nuevo también | Sí | en la mesa 2 (/m/mesa) |
|  | y en otra pestaña de verdad, /m/mesa dice su mesa y el nombre del restaurante | Sí | dice «Estás en la mesa 1»; dice «La Ceiba» |
| [iPhone · recargar tras unirse con el QR, con el arreglo de T-4.144](https://github.com/KlvinLopez/carta/actions/runs/52683125072/job/163042132112)<br>Antes: [verde](https://github.com/KlvinLopez/carta/actions/runs/52677039454/job/163022154315), [verde](https://github.com/KlvinLopez/carta/actions/runs/52677383527/job/163023257813), [verde](https://github.com/KlvinLopez/carta/actions/runs/52677824022/job/163024655718) | quien se unió con el QR del mesero recarga y sigue en su mesa | Sí | en la mesa 1 (/m/mesa/menu) |
|  | y al cargar /m/mesa de nuevo sigue en su mesa | Sí | en la mesa 1 (/m/mesa) |
|  | y «Seguir en la mesa» tras escanear otra lo regresa a la suya | Sí | en la mesa 1 (/m/mesa) |
|  | con las seis cifras, recargar deja a la persona en su mesa | Sí | en la mesa 2 (/m/<codigo>/menu) |
|  | y con las seis cifras, cargar /m/mesa de nuevo también | Sí | en la mesa 2 (/m/mesa) |
|  | y en otra pestaña de verdad, /m/mesa dice su mesa y el nombre del restaurante | Sí | dice «Estás en la mesa 1»; dice «La Ceiba» |
| [iPhone · recargar tras unirse con el QR, con T-4.145](https://github.com/KlvinLopez/carta/actions/runs/52699895311/job/163097451495)<br>Antes: [verde](https://github.com/KlvinLopez/carta/actions/runs/52698059772/job/163090808295) | quien se unió con el QR del mesero recarga y sigue en su mesa | Sí | en la mesa 1 (/m/mesa/menu) |
|  | sin red, con el QR del mesero: lo que enseña al recargar el menú | Medido, sin juzgar | «Sin conexión», sin precios (/m/mesa/menu); no dice «La Ceiba» |
|  | y al cargar /m/mesa de nuevo sigue en su mesa | Sí | en la mesa 1 (/m/mesa) |
|  | y «Seguir en la mesa» tras escanear otra lo regresa a la suya | Sí | en la mesa 1 (/m/mesa) |
|  | con las seis cifras, recargar deja a la persona en su mesa | Sí | en la mesa 2 (/m/<codigo>/menu) |
|  | sin red, recargar la propia mesa la sigue enseñando, con su nombre y su carta | Sí | 24 precios a la vista (/m/<codigo>/menu); dice «La Ceiba» |
|  | y con las seis cifras, cargar /m/mesa de nuevo también | Sí | en la mesa 2 (/m/mesa) |
|  | y en otra pestaña de verdad, /m/mesa dice su mesa y el nombre del restaurante | Sí | dice «Estás en la mesa 1»; dice «La Ceiba» |
| [iPhone · iOS 18: recargar tras unirse con el QR, con T-4.145](https://github.com/KlvinLopez/carta/actions/runs/52699895311/job/163097451498)<br>Antes: [verde](https://github.com/KlvinLopez/carta/actions/runs/52698059772/job/163090808255) | quien se unió con el QR del mesero recarga y sigue en su mesa | Sí | en la mesa 1 (/m/mesa/menu) |
|  | sin red, con el QR del mesero: lo que enseña al recargar el menú | Medido, sin juzgar | «Sin conexión», sin precios (/m/mesa/menu); no dice «La Ceiba» |
|  | y al cargar /m/mesa de nuevo sigue en su mesa | Sí | en la mesa 1 (/m/mesa) |
|  | y «Seguir en la mesa» tras escanear otra lo regresa a la suya | Sí | en la mesa 1 (/m/mesa) |
|  | con las seis cifras, recargar deja a la persona en su mesa | Sí | en la mesa 2 (/m/<codigo>/menu) |
|  | sin red, recargar la propia mesa la sigue enseñando, con su nombre y su carta | Sí | 24 precios a la vista (/m/<codigo>/menu); dice «La Ceiba» |
|  | y con las seis cifras, cargar /m/mesa de nuevo también | Sí | en la mesa 2 (/m/mesa) |
|  | y en otra pestaña de verdad, /m/mesa dice su mesa y el nombre del restaurante | Sí | dice «Estás en la mesa 1»; dice «La Ceiba» |
| [Android · recargar tras unirse con el QR del mesero](https://github.com/KlvinLopez/carta/actions/runs/52688563097/job/163059614088)<br>Antes: [rojo](https://github.com/KlvinLopez/carta/actions/runs/52672843303/job/163008088405) | quien se unió con el QR del mesero recarga y sigue en su mesa | Sí | en la mesa 1 (/m/mesa/menu) |
|  | y al cargar /m/mesa de nuevo sigue en su mesa | Sí | en la mesa 1 (/m/mesa) |
|  | y «Seguir en la mesa» tras escanear otra lo regresa a la suya | Sí | en la mesa 1 (/m/mesa) |
|  | con las seis cifras, recargar deja a la persona en su mesa | Sí | en la mesa 2 (/m/<codigo>/menu) |
|  | y con las seis cifras, cargar /m/mesa de nuevo también | Sí | en la mesa 2 (/m/mesa) |
|  | y en otra pestaña de verdad, /m/mesa dice su mesa y el nombre del restaurante | Sí | dice «Estás en la mesa 1»; dice «La Ceiba» |
| [Android · recargar tras unirse con el QR, con el arreglo de T-4.144](https://github.com/KlvinLopez/carta/actions/runs/52683125072/job/163041867104)<br>Antes: [rojo](https://github.com/KlvinLopez/carta/actions/runs/52677039454/job/163021856697), [rojo](https://github.com/KlvinLopez/carta/actions/runs/52677383527/job/163023001546), [rojo](https://github.com/KlvinLopez/carta/actions/runs/52677824022/job/163024439831), [verde](https://github.com/KlvinLopez/carta/actions/runs/52678491771/job/163026706216) | quien se unió con el QR del mesero recarga y sigue en su mesa | Sí | en la mesa 1 (/m/mesa/menu) |
|  | y al cargar /m/mesa de nuevo sigue en su mesa | Sí | en la mesa 1 (/m/mesa) |
|  | y «Seguir en la mesa» tras escanear otra lo regresa a la suya | Sí | en la mesa 1 (/m/mesa) |
|  | con las seis cifras, recargar deja a la persona en su mesa | Sí | en la mesa 2 (/m/<codigo>/menu) |
|  | y con las seis cifras, cargar /m/mesa de nuevo también | Sí | en la mesa 2 (/m/mesa) |
|  | y en otra pestaña de verdad, /m/mesa dice su mesa y el nombre del restaurante | Sí | dice «Estás en la mesa 1»; dice «La Ceiba» |
| [Android · recargar tras unirse con el QR, con T-4.145](https://github.com/KlvinLopez/carta/actions/runs/52699895311/job/163096970872)<br>Antes: [verde](https://github.com/KlvinLopez/carta/actions/runs/52698059772/job/163090593075) | quien se unió con el QR del mesero recarga y sigue en su mesa | Sí | en la mesa 1 (/m/mesa/menu) |
|  | sin red, con el QR del mesero: lo que enseña al recargar el menú | Medido, sin juzgar | «Sin conexión», sin precios (/m/mesa/menu); no dice «La Ceiba» |
|  | y al cargar /m/mesa de nuevo sigue en su mesa | Sí | en la mesa 1 (/m/mesa) |
|  | y «Seguir en la mesa» tras escanear otra lo regresa a la suya | Sí | en la mesa 1 (/m/mesa) |
|  | con las seis cifras, recargar deja a la persona en su mesa | Sí | en la mesa 2 (/m/<codigo>/menu) |
|  | sin red, recargar la propia mesa la sigue enseñando, con su nombre y su carta | Sí | 24 precios a la vista (/m/<codigo>/menu); dice «La Ceiba» |
|  | y con las seis cifras, cargar /m/mesa de nuevo también | Sí | en la mesa 2 (/m/mesa) |
|  | y en otra pestaña de verdad, /m/mesa dice su mesa y el nombre del restaurante | Sí | dice «Estás en la mesa 1»; dice «La Ceiba» |
| [iPhone · medición: la inercia cuando entran pedidos](https://github.com/KlvinLopez/carta/actions/runs/52683070990/job/163042033143) | sin autorizar se ve un código y ningún nombre | Sí | — |
|  | la medición tiene sus vueltas con dato (no juzga a Carta: las cifras van arriba) | Sí | 10 de 10 deslizamientos; 5 de 5 arrastres |
|  | aprobado, pasa solo a los nombres en 10 segundos o menos | Sí | 3.42 s |
| [iPhone · medición: lo mismo, sin la compensación](https://github.com/KlvinLopez/carta/actions/runs/52683070990/job/163042033221) | sin autorizar se ve un código y ningún nombre | Sí | — |
|  | la medición tiene sus vueltas con dato (no juzga a Carta: las cifras van arriba) | Sí | 10 de 10 deslizamientos; 5 de 5 arrastres |
|  | aprobado, pasa solo a los nombres en 10 segundos o menos | Sí | 3.12 s |
| [iPhone · iOS 18: medición de la inercia cuando entran pedidos](https://github.com/KlvinLopez/carta/actions/runs/52683070990/job/163042040850) | sin autorizar se ve un código y ningún nombre | Sí | — |
|  | la medición tiene sus vueltas con dato (no juzga a Carta: las cifras van arriba) | Sí | 10 de 10 deslizamientos; 5 de 5 arrastres |
|  | aprobado, pasa solo a los nombres en 10 segundos o menos | Sí | 3.87 s |
| [iPhone · iOS 18: medición, sin la compensación](https://github.com/KlvinLopez/carta/actions/runs/52683070990/job/163042032930) | sin autorizar se ve un código y ningún nombre | Sí | — |
|  | la medición tiene sus vueltas con dato (no juzga a Carta: las cifras van arriba) | Sí | 10 de 10 deslizamientos; 5 de 5 arrastres |
|  | aprobado, pasa solo a los nombres en 10 segundos o menos | Sí | 3.79 s |
| [Android · medición: la inercia cuando entran pedidos](https://github.com/KlvinLopez/carta/actions/runs/52683070990/job/163041725530) | sin autorizar se ve un código y ningún nombre | Sí | — |
|  | la medición tiene sus vueltas con dato (no juzga a Carta: las cifras van arriba) | Sí | 10 de 10 deslizamientos; 5 de 5 arrastres |
|  | aprobado, pasa solo a los nombres en 10 segundos o menos | Sí | 2.96 s |
| [Android · medición: lo mismo, sin la compensación](https://github.com/KlvinLopez/carta/actions/runs/52683070990/job/163041725487) | sin autorizar se ve un código y ningún nombre | Sí | — |
|  | la medición tiene sus vueltas con dato (no juzga a Carta: las cifras van arriba) | Sí | 10 de 10 deslizamientos; 5 de 5 arrastres |
|  | aprobado, pasa solo a los nombres en 10 segundos o menos | Sí | 3.47 s |
| [Android · un nombre en «Agotado» con el teclado abierto](https://github.com/KlvinLopez/carta/actions/runs/52748451175/job/163259165182)<br>Antes: [verde](https://github.com/KlvinLopez/carta/actions/runs/52670792684/job/163001415118), [verde](https://github.com/KlvinLopez/carta/actions/runs/52688563097/job/163059614106) | sin autorizar se ve un código y ningún nombre | Sí | — |
|  | con el teclado abierto, el primer toque en un nombre abre su ficha y sólo la suya | Sí | 3 de 3 |
|  | y con el teclado cerrado, el mismo toque abre la misma ficha | Sí | 3 de 3 |
|  | aprobado, pasa solo a los nombres en 10 segundos o menos | Sí | 3.39 s |
| [iPhone · la tarjeta de los avisos en «Mesas»](https://github.com/KlvinLopez/carta/actions/runs/52695170151/job/163081665782)<br>Antes: [rojo](https://github.com/KlvinLopez/carta/actions/runs/52670792684/job/163001733752), [rojo](https://github.com/KlvinLopez/carta/actions/runs/52673104133/job/163009272710), [rojo](https://github.com/KlvinLopez/carta/actions/runs/52676930159/job/163021815407), [verde](https://github.com/KlvinLopez/carta/actions/runs/52680206793/job/163032586799) | sin autorizar se ve un código y ningún nombre | Sí | — |
|  | la tarjeta de los avisos llega sin mover las mesas que se veían | Sí | 12 mesas a la vista; la que más se movió, 0.4 px |
|  | un toque en una mesa justo cuando llega la tarjeta no cae en su botón ni abre nada | Sí | 145 ms sin efecto · 106 ms sin efecto |
|  | aprobado, pasa solo a los nombres en 10 segundos o menos | Sí | 7.16 s |
| [Android · la tarjeta de los avisos en «Mesas»](https://github.com/KlvinLopez/carta/actions/runs/52752360585/job/163272321999)<br>Antes: [verde](https://github.com/KlvinLopez/carta/actions/runs/52670792684/job/163001415072), [verde](https://github.com/KlvinLopez/carta/actions/runs/52688563097/job/163059614152) | sin autorizar se ve un código y ningún nombre | Sí | — |
|  | la tarjeta de los avisos llega sin mover las mesas que se veían | Sí | 14 mesas a la vista; la que más se movió, 0.5 px |
|  | un toque en una mesa justo cuando llega la tarjeta no cae en su botón ni abre nada | Sí | 172 ms sin efecto · 202 ms sin efecto |
|  | aprobado, pasa solo a los nombres en 10 segundos o menos | Sí | 3.01 s |
| [iPhone · la letra grande del iPhone](https://github.com/KlvinLopez/carta/actions/runs/52748451175/job/163259534108)<br>Antes: [verde](https://github.com/KlvinLopez/carta/actions/runs/52667504485/job/162990942767) | Es una medida: no juzga | — | sus cifras están en las tablas de medidas |
| [iPhone · la letra grande del iPhone, en iOS 18](https://github.com/KlvinLopez/carta/actions/runs/52748451175/job/163259534080)<br>Antes: [verde](https://github.com/KlvinLopez/carta/actions/runs/52667504485/job/162990942768) | Es una medida: no juzga | — | sus cifras están en las tablas de medidas |
| [Android · la letra grande del Android](https://github.com/KlvinLopez/carta/actions/runs/52748451175/job/163259165295)<br>Antes: [verde](https://github.com/KlvinLopez/carta/actions/runs/52667504485/job/162990596604) | Es una medida: no juzga | — | sus cifras están en las tablas de medidas |
| [Android · el teclado y las seis cifras](https://github.com/KlvinLopez/carta/actions/runs/52688563097/job/163059614103)<br>Antes: [rojo](https://github.com/KlvinLopez/carta/actions/runs/51975378027/job/160699503133), [verde](https://github.com/KlvinLopez/carta/actions/runs/51976580496/job/160703291230), [verde](https://github.com/KlvinLopez/carta/actions/runs/52014073891/job/160822996133) | «Unirme a la mesa» abre la hoja al primer toque | Sí | 5 de 5 |
|  | con el teclado abierto se ven enteras las seis cifras | Sí | 5 de 5 |
|  | y «Entrar a la mesa» | Sí | 5 de 5 |
|  | que contesta al primer toque, sin deslizar ni guardar el teclado | Sí | 5 de 5 |
| [Android · el teclado y las seis cifras, con el arreglo de T-4.104](https://github.com/KlvinLopez/carta/actions/runs/51984457164/job/160728276572) | con el teclado abierto se ven enteras las seis cifras | Sí | 5 de 5 |
|  | y «Entrar a la mesa» | Sí | 5 de 5 |
|  | que contesta al primer toque, sin deslizar ni guardar el teclado | Sí | 5 de 5 |
| [Android · la nota](https://github.com/KlvinLopez/carta/actions/runs/52688563097/job/163059614196)<br>Antes: [rojo](https://github.com/KlvinLopez/carta/actions/runs/51905782035/job/160479429826), [rojo](https://github.com/KlvinLopez/carta/actions/runs/51906170804/job/160480681374), [rojo](https://github.com/KlvinLopez/carta/actions/runs/51906892321/job/160483022941), [rojo](https://github.com/KlvinLopez/carta/actions/runs/51906917862/job/160483081448), [rojo](https://github.com/KlvinLopez/carta/actions/runs/51907497523/job/160484938803), [verde](https://github.com/KlvinLopez/carta/actions/runs/51908402916/job/160487843360), [rojo](https://github.com/KlvinLopez/carta/actions/runs/51908944027/job/160489590552), [verde](https://github.com/KlvinLopez/carta/actions/runs/51909777815/job/160492196493), [verde](https://github.com/KlvinLopez/carta/actions/runs/51912549470/job/160501062454), [verde](https://github.com/KlvinLopez/carta/actions/runs/52014073891/job/160822996002), [verde](https://github.com/KlvinLopez/carta/actions/runs/52020426013/job/160843317653) | al salir la ronda, «Pedir otra vez» queda a la vista | Sí | 10 de 10 |
|  | cerrando antes el teclado (control), la nota llega | Sí | 5 de 5 |
|  | sin cerrar el teclado, la nota llega | Sí | 5 de 5 |
| [Android · el teléfono del mesero](https://github.com/KlvinLopez/carta/actions/runs/52688563097/job/163059614256)<br>Antes: [rojo](https://github.com/KlvinLopez/carta/actions/runs/51905782035/job/160479429840), [rojo](https://github.com/KlvinLopez/carta/actions/runs/51906170804/job/160480681130), [rojo](https://github.com/KlvinLopez/carta/actions/runs/51906892321/job/160483022865), [rojo](https://github.com/KlvinLopez/carta/actions/runs/51906917862/job/160483081457), [rojo](https://github.com/KlvinLopez/carta/actions/runs/51907497523/job/160484938770), [rojo](https://github.com/KlvinLopez/carta/actions/runs/51908944027/job/160489590535), [rojo](https://github.com/KlvinLopez/carta/actions/runs/51910000737/job/160492909692), [rojo](https://github.com/KlvinLopez/carta/actions/runs/51911289309/job/160497024547), [verde](https://github.com/KlvinLopez/carta/actions/runs/51912549470/job/160501062391), [rojo](https://github.com/KlvinLopez/carta/actions/runs/52014073891/job/160822996016), [verde](https://github.com/KlvinLopez/carta/actions/runs/52020426013/job/160843317613) | sin autorizar se ve un código y ningún nombre | Sí | — |
|  | sin comandas, silencio (el oído no inventa) | Sí | — |
|  | la comanda se ve en 1 segundo o menos | Sí | 0.10 s · 0.09 s · 0.12 s · 0.03 s · 0.08 s |
|  | y suena una sola vez, en 1 segundo o menos | Sí | 0.10 s · 0.09 s · 0.12 s · 0.03 s · 0.08 s |
|  | tras el bloqueo (20, 20, 20, 20, 300 s) está al día en 3 segundos o menos | Sí | 0.00 s · 0.00 s · 0.00 s · 0.00 s · 0.05 s |
|  | dice «Sin conexión. Reintentando…» en un minuto o menos | Sí | 54.76 s · 18.69 s · 18.60 s |
|  | al volver, la comanda aparece sola en unos 10 segundos | Sí | 5.54 s · 6.08 s · 6.01 s |
|  | y suena al volver | Sí | 5.79 s · 6.58 s · 6.48 s |
|  | dado de baja, vuelve solo a la pantalla del código | Sí | 3.60 s · 0.09 s · 0.14 s · 0.11 s · 0.11 s |
|  | aprobado, pasa solo a los nombres en 10 segundos o menos | Sí | 2.98 s · 4.58 s · 4.77 s · 4.79 s · 4.71 s · 4.76 s |
| [Android · el teléfono del mesero, otra vez](https://github.com/KlvinLopez/carta/actions/runs/52023667276/job/160853661103)<br>Antes: [rojo](https://github.com/KlvinLopez/carta/actions/runs/52020426013/job/160843317652) | **No comprobó nada** | — | el trabajo acabó en verde |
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
| [Android · una mesa sin movimiento](https://github.com/KlvinLopez/carta/actions/runs/52688563097/job/163059614296)<br>Antes: [rojo](https://github.com/KlvinLopez/carta/actions/runs/51910000737/job/160492909720), [rojo](https://github.com/KlvinLopez/carta/actions/runs/51911289309/job/160497024593), [verde](https://github.com/KlvinLopez/carta/actions/runs/51912549470/job/160501062468), [verde](https://github.com/KlvinLopez/carta/actions/runs/52014073891/job/160822996087) | sin autorizar se ve un código y ningún nombre | Sí | — |
|  | la mesa quieta sale arriba entre los 3 minutos y los 3 y medio | Sí | 3:26 |
|  | la mesa quieta suena una sola vez | Sí | 3:27 |
|  | «Todo bien» quita la fila | Sí | — |
|  | si llegó a los 3 minutos con el teléfono bloqueado, al desbloquear la fila se ve | Sí | 0.1 s |
|  | y no suena | Sí | — |
|  | aprobado, pasa solo a los nombres en 10 segundos o menos | Sí | 2.78 s |
| [Android · una mesa con dos teléfonos a la vez](https://github.com/KlvinLopez/carta/actions/runs/52692936253/job/163073922861)<br>Antes: [rojo](https://github.com/KlvinLopez/carta/actions/runs/51913440135/job/160503886433), [rojo](https://github.com/KlvinLopez/carta/actions/runs/51914462274/job/160507110443), [rojo](https://github.com/KlvinLopez/carta/actions/runs/51915108338/job/160509141069), [rojo](https://github.com/KlvinLopez/carta/actions/runs/51916138204/job/160512434858), [rojo](https://github.com/KlvinLopez/carta/actions/runs/51975378027/job/160699503115), [verde](https://github.com/KlvinLopez/carta/actions/runs/51976548334/job/160703176089), [verde](https://github.com/KlvinLopez/carta/actions/runs/51992590994/job/160754135138), [verde](https://github.com/KlvinLopez/carta/actions/runs/52014073891/job/160822996034), [verde](https://github.com/KlvinLopez/carta/actions/runs/52020426013/job/160843317693), [rojo](https://github.com/KlvinLopez/carta/actions/runs/52688563097/job/163059614204) | las tres cuentas quedaron pagadas y la mesa, libre | Sí | — |
|  | lo que agrega otro se ve en 1 segundo o menos | Sí | 0.32 s · 0.14 s · 0.08 s · 0.13 s · 0.05 s |
|  | el mesero ve la comanda en 1 segundo o menos | Sí | 0.32 s · 0.20 s · 0.35 s · 0.29 s · 0.39 s |
|  | el comensal ve que su ronda está en cocina en 1 segundo o menos | Sí | 0.13 s · 0.17 s · 0.14 s · 0.20 s · 0.75 s |
|  | la tarjeta de la mesa dijo cada fase | Sí | Ordenando · 1 de 3 listos: 0 ms · Pagando: 427 ms · Por limpiar: 21 ms · Libre: 0 ms |
| [Android · cambiarse de mesa](https://github.com/KlvinLopez/carta/actions/runs/52688563097/job/163059614176)<br>Antes: [rojo](https://github.com/KlvinLopez/carta/actions/runs/51909777815/job/160492196506), [verde](https://github.com/KlvinLopez/carta/actions/runs/51911289309/job/160497024641), [verde](https://github.com/KlvinLopez/carta/actions/runs/52014073891/job/160822995961) | dice en qué mesa estás y ofrece quedarte | Sí | sentado en la 1 |
|  | «Cambiarme a esta mesa» lo cambió 5 de 5 veces | Sí | 5 de 5; ahora está en la 6 |
|  | con algo pedido no ofrece cambiarse, dice por qué y te deja donde estabas | Sí | sentado en la 6 |
|  | «Seguir en la mesa» lo regresa a la suya | Sí | — |
| [Android · el panel del dueño](https://github.com/KlvinLopez/carta/actions/runs/52688563097/job/163059614182)<br>Antes: [rojo](https://github.com/KlvinLopez/carta/actions/runs/51906892321/job/160483022860), [rojo](https://github.com/KlvinLopez/carta/actions/runs/51906917862/job/160483081502), [rojo](https://github.com/KlvinLopez/carta/actions/runs/51907497523/job/160484938806), [verde](https://github.com/KlvinLopez/carta/actions/runs/51908402916/job/160487843466), [verde](https://github.com/KlvinLopez/carta/actions/runs/51912549470/job/160501062585), [verde](https://github.com/KlvinLopez/carta/actions/runs/52014073891/job/160822996009), [verde](https://github.com/KlvinLopez/carta/actions/runs/52028740834/job/160869850582) | la dirección de antes lleva al panel en la suya | Sí | https://panel.carta.test:8443/admin/acceso |
|  | y dice que tu panel estrena dirección | Sí | — |
|  | entró a su menú con el enlace del correo | Sí | — |
|  | el panel dice que se copió | Sí | — |
|  | la comanda aparece sola en Pedidos en 1 segundo o menos | Sí | 0.65 s · 0.60 s · 0.12 s · 0.09 s · 0.08 s |
| [Android · los avisos de la dueña](https://github.com/KlvinLopez/carta/actions/runs/52688563097/job/163059614143)<br>Antes: [rojo](https://github.com/KlvinLopez/carta/actions/runs/51905782035/job/160479429882), [rojo](https://github.com/KlvinLopez/carta/actions/runs/51906170804/job/160480681342), [rojo](https://github.com/KlvinLopez/carta/actions/runs/51906892321/job/160483022912), [rojo](https://github.com/KlvinLopez/carta/actions/runs/51906917862/job/160483081487), [rojo](https://github.com/KlvinLopez/carta/actions/runs/51907497523/job/160484938725), [rojo](https://github.com/KlvinLopez/carta/actions/runs/51908402916/job/160487843297), [rojo](https://github.com/KlvinLopez/carta/actions/runs/51909777815/job/160492196538), [rojo](https://github.com/KlvinLopez/carta/actions/runs/51910688639/job/160495113291), [rojo](https://github.com/KlvinLopez/carta/actions/runs/51911289309/job/160497024525), [rojo](https://github.com/KlvinLopez/carta/actions/runs/51911597465/job/160497970404), [rojo](https://github.com/KlvinLopez/carta/actions/runs/51912549470/job/160501062487), [rojo](https://github.com/KlvinLopez/carta/actions/runs/51914161512/job/160506167427), [rojo](https://github.com/KlvinLopez/carta/actions/runs/51915874418/job/160511581389), [rojo](https://github.com/KlvinLopez/carta/actions/runs/52014073891/job/160822996089) | el panel dice «Activado»: la de prueba llegó por Google, se enseñó y mandó su acuse | Sí | al intento 1 |
|  | el teléfono está bloqueado con número | Sí | — |
|  | Chrome ya no está entre las apps recientes | Sí | pidiéndole al sistema que quite su tarea; procesos de Chrome: ninguno |
|  | el ajuste se puede cambiar tocando el teléfono | Sí | — |
|  | en uso: llega en menos de un minuto | Sí | 0.4 s · 0.4 s · 0.4 s · 0.4 s · 0.4 s |
|  | bloqueado: llega en menos de un minuto | Sí | 0.4 s · 0.4 s · 0.4 s · 0.4 s · 0.4 s |
|  | Chrome cerrado y bloqueado: llega en menos de un minuto | Sí | 1.1 s · 0.4 s · 0.4 s · 0.4 s · 0.4 s |
|  | sueño ligero: no llega, y sale en cuanto el teléfono despierta (es un límite de Chrome) | Sí | dormido, 0 de 5; al despertar, 1.6 s |
|  | sueño profundo: no llega, y sale en cuanto el teléfono despierta (es un límite de Chrome) | Sí | dormido, 0 de 5; al despertar, 4.2 s |
|  | sueño profundo, con Chrome sin límite de batería: llega en menos de 4 minutos | Sí | 35.3 s · 179.1 s · 179.2 s · 179.3 s · 179.2 s |
|  | tras «Salir» ese teléfono ya no está en la lista | Sí | 0 en la lista |
| [Android · los avisos con el teléfono quieto 42 minutos](https://github.com/KlvinLopez/carta/actions/runs/51914406065/job/160506893429) | el panel dice «Activado»: la de prueba llegó por Google, se enseñó y mandó su acuse | Sí | al intento 1 |
|  | bloqueado y sin tocarlo 42 minutos: cada aviso llega en menos de 4 minutos | **No** | 7 de 19 a tiempo; el que más esperó, 17.3 min |
|  | Chrome ya no está entre las apps recientes | Sí | deslizando su tarjeta; procesos de Chrome: ninguno |
| [Android · los avisos con el teléfono quieto 42 minutos y Chrome sin restricciones](https://github.com/KlvinLopez/carta/actions/runs/51976184644/job/160702028897)<br>Antes: [rojo](https://github.com/KlvinLopez/carta/actions/runs/51975378027/job/160699503089) | el panel dice «Activado»: la de prueba llegó por Google, se enseñó y mandó su acuse | **No** | Avisos  Si una comanda lleva 10 minutos sin atender, avisamos a tu personal. Si pasa de 25 minutos, a ti (a los 10 si nadie del personal lo recibe).  No nos llegó la confirmación. Prueba otra vez.  Activar en este teléfono  Todavía no tienes ningún teléfono conectado.  Conectar un iPhone |
|  | el guion llegó al final | **No** | El teléfono no quedó en la lista: no hay a quién mandarle. |
| [Android · la cámara lee el QR](https://github.com/KlvinLopez/carta/actions/runs/52688563097/job/163059614252)<br>Antes: [rojo](https://github.com/KlvinLopez/carta/actions/runs/51905782035/job/160479429674), [rojo](https://github.com/KlvinLopez/carta/actions/runs/51906170804/job/160480681231), [rojo](https://github.com/KlvinLopez/carta/actions/runs/51906892321/job/160483022914), [rojo](https://github.com/KlvinLopez/carta/actions/runs/51906917862/job/160483081473), [rojo](https://github.com/KlvinLopez/carta/actions/runs/51907497523/job/160484938842), [rojo](https://github.com/KlvinLopez/carta/actions/runs/51908402916/job/160487843336), [rojo](https://github.com/KlvinLopez/carta/actions/runs/51909117905/job/160490130291), [rojo](https://github.com/KlvinLopez/carta/actions/runs/51909777815/job/160492196535), [rojo](https://github.com/KlvinLopez/carta/actions/runs/51910688639/job/160495113340), [rojo](https://github.com/KlvinLopez/carta/actions/runs/51911597465/job/160497970405), [verde](https://github.com/KlvinLopez/carta/actions/runs/51912549470/job/160501063640), [verde](https://github.com/KlvinLopez/carta/actions/runs/51987362725/job/160737535419), [verde](https://github.com/KlvinLopez/carta/actions/runs/52014073891/job/160822996008) | este Chrome trae lector de QR | Sí | ["aztec","code_128","code_39","code_93","codabar","data_matrix","ean_13","ean_8","itf","pdf417","qr_code","upc_a","upc_e"] |
|  | la cámara está encendida y tiene delante el QR de una mesa | Sí | 1 QR a la vista |
|  | y con ése Carta no escribe nada | Sí | el campo dice «» |
|  | la cámara leyó el código y el aparato quedó autorizado, 5 de 5 veces | Sí | 0.5 s · 0.9 s · 0.9 s · 0.6 s · 0.6 s |
| [Android · el ícono del personal en la pantalla de inicio](https://github.com/KlvinLopez/carta/actions/runs/52737158505/job/163221112956) | el ícono queda en la pantalla de inicio con el nombre «Personal» | Sí | «Personal» |
|  | el ícono abre la entrada del personal, sin la barra de Chrome | Sí | /staff/<slug> · standalone true |

<!-- /tabla:medido -->

### Los controles

El mismo guion, con Carta rota a propósito. Si no sale en rojo, la prueba no vigila nada.

<!-- tabla:controles -->

| Control | Qué salió en rojo |
|---|---|
| [Android · control: el ícono del personal con el manifiesto de la carta, con T-4.159](https://github.com/KlvinLopez/carta/actions/runs/52748451175/job/163259165222) | el ícono queda en la pantalla de inicio con el nombre «Personal»: «Carta»<br>el ícono abre la entrada del personal, sin la barra de Chrome: / · standalone true |
| [iPhone · control: la nota corregida con la red lenta, antes del último arreglo de T-4.97](https://github.com/KlvinLopez/carta/actions/runs/51987834201/job/160739352886)<br>Antes: [rojo](https://github.com/KlvinLopez/carta/actions/runs/51980743423/job/160716726965), [rojo](https://github.com/KlvinLopez/carta/actions/runs/51982912827/job/160723656515), [rojo](https://github.com/KlvinLopez/carta/actions/runs/51984710910/job/160729345297) | con la red lenta, corregida después de tocar «Confirmar»: llega la del campo: 0 de 5 |
| [iPhone · control: la nota, sin guardarla](https://github.com/KlvinLopez/carta/actions/runs/52705085458/job/163113848493)<br>Antes: [verde](https://github.com/KlvinLopez/carta/actions/runs/51975378027/job/160699767506), [rojo](https://github.com/KlvinLopez/carta/actions/runs/52014073891/job/160823244563), [verde](https://github.com/KlvinLopez/carta/actions/runs/52020426013/job/160843586501) | cerrando antes el teclado (control), la nota llega: 0 de 5<br>sin cerrar el teclado, la nota llega: 0 de 5 |
| [iPhone · control: escribir y cerrar la hoja, sin la segunda parte de T-4.107](https://github.com/KlvinLopez/carta/actions/runs/52001343610/job/160782458217) | **El control no cuenta: no cayó «tras escribir una nota y cerrar la hoja»** |
| [iPhone · control: escribir y cerrar la hoja, sin la segunda parte de T-4.107, en iOS 18](https://github.com/KlvinLopez/carta/actions/runs/52001343610/job/160782458309) | tras escribir una nota y cerrar la hoja, el menú sigue donde estaba: 0 de 5 (quedó en 500, 500, 500, 500, 500 y estaba en 300)<br>al cerrar la hoja con el teclado todavía abierto, el menú sigue donde estaba: 0 de 5 (quedó en 500, 500, 500, 500, 500 y estaba en 300) |
| [iPhone · control: deslizar una hoja, con el fondo suelto](https://github.com/KlvinLopez/carta/actions/runs/52713562139/job/163141889088)<br>Antes: [verde](https://github.com/KlvinLopez/carta/actions/runs/51992590994/job/160754391169), [verde](https://github.com/KlvinLopez/carta/actions/runs/52014073891/job/160823244620) | el fondo suelto · el encabezado: lo de atrás no se mueve: 0 de 3 (se movió 100, 100, 97)<br>el fondo suelto · el espacio de abajo: lo de atrás no se mueve: 0 de 3 (se movió 204, 347, 198)<br>el fondo suelto · el fondo oscuro: lo de atrás no se mueve: 0 de 3 (se movió -180, -180, -185) |
| [iPhone · control: la mesa, sin avisos](https://github.com/KlvinLopez/carta/actions/runs/52731614732/job/163202832706)<br>Antes: [verde](https://github.com/KlvinLopez/carta/actions/runs/51975378027/job/160699767481), [verde](https://github.com/KlvinLopez/carta/actions/runs/51977111015/job/160705202596), [verde](https://github.com/KlvinLopez/carta/actions/runs/52014073891/job/160823244602), [rojo](https://github.com/KlvinLopez/carta/actions/runs/52722213729/job/163171080863) | lo que agrega otro se ve en 1 segundo o menos: 0.28 s · 2.25 s · 2.29 s · 2.30 s · 2.06 s<br>el mesero ve la comanda en 1 segundo o menos: 4.84 s · 1.37 s<br>el comensal ve que su ronda está en cocina en 1 segundo o menos: 8.04 s · no |
| [iPhone · control: la mesa sin avisos, con master (1 de 3)](https://github.com/KlvinLopez/carta/actions/runs/52726902412/job/163186910282) | lo que agrega otro se ve en 1 segundo o menos: 1.20 s · 2.18 s · 2.17 s · 2.24 s · 2.21 s<br>el mesero ve la comanda en 1 segundo o menos: 4.90 s · 4.53 s<br>el comensal ve que su ronda está en cocina en 1 segundo o menos: 5.58 s · no |
| [iPhone · control: la mesa sin avisos, con master (2 de 3)](https://github.com/KlvinLopez/carta/actions/runs/52727313116/job/163188315427) | lo que agrega otro se ve en 1 segundo o menos: 1.55 s · 2.19 s · 2.28 s · 2.31 s · 2.30 s<br>el mesero ve la comanda en 1 segundo o menos: 4.72 s · 2.62 s<br>el comensal ve que su ronda está en cocina en 1 segundo o menos: 2.90 s · no |
| [iPhone · control: la mesa sin avisos, con master (3 de 3)](https://github.com/KlvinLopez/carta/actions/runs/52729444580/job/163195430588) | lo que agrega otro se ve en 1 segundo o menos: 1.67 s · 2.02 s · 2.14 s · 2.17 s · 2.20 s<br>el mesero ve la comanda en 1 segundo o menos: 5.05 s · 2.19 s<br>el comensal ve que su ronda está en cocina en 1 segundo o menos: 4.26 s · no |
| [iPhone · control: el panel, sin avisos](https://github.com/KlvinLopez/carta/actions/runs/52724958377/job/163180406760)<br>Antes: [verde](https://github.com/KlvinLopez/carta/actions/runs/51914286462/job/160506744033), [verde](https://github.com/KlvinLopez/carta/actions/runs/51975378027/job/160699767603), [verde](https://github.com/KlvinLopez/carta/actions/runs/52014073891/job/160823244549) | la comanda aparece sola en Pedidos en 1 segundo o menos: 1.96 s · 3.76 s · 4.00 s · 3.91 s · 3.91 s |
| [iPhone · control: cambiarse, sin pedir el cambio](https://github.com/KlvinLopez/carta/actions/runs/52741805992/job/163237165152)<br>Antes: [verde](https://github.com/KlvinLopez/carta/actions/runs/51975378027/job/160699767467), [verde](https://github.com/KlvinLopez/carta/actions/runs/52014073891/job/160823244554) | «Cambiarme a esta mesa» lo cambió 5 de 5 veces: 0 de 5; ahora está en la 1 |
| [iPhone · control: el mesero, sin avisos ni sonido](https://github.com/KlvinLopez/carta/actions/runs/52740153875/job/163231587502)<br>Antes: [verde](https://github.com/KlvinLopez/carta/actions/runs/51975378027/job/160699767601), [verde](https://github.com/KlvinLopez/carta/actions/runs/51979461587/job/160712680733), [verde](https://github.com/KlvinLopez/carta/actions/runs/52014073891/job/160823244731) | la comanda se ve en 1 segundo o menos: 1.95 s · 3.65 s · 4.03 s · 3.58 s · 3.94 s |
| [iPhone · control: el toque pegado, sin la guarda](https://github.com/KlvinLopez/carta/actions/runs/52753887941/job/163277900123)<br>Antes: [verde](https://github.com/KlvinLopez/carta/actions/runs/52667504485/job/162990942729), [verde](https://github.com/KlvinLopez/carta/actions/runs/52698359461/job/163091952833) | un toque pegado a lo que se pidió, que acaba de llegar, no hace nada: 295 ms cerró · 206 ms cerró · 202 ms cerró |
| [Android · control: el toque pegado, sin la guarda](https://github.com/KlvinLopez/carta/actions/runs/52753887941/job/163277510740)<br>Antes: [rojo](https://github.com/KlvinLopez/carta/actions/runs/52667504485/job/162990596622), [verde](https://github.com/KlvinLopez/carta/actions/runs/52668422603/job/162993569769), [verde](https://github.com/KlvinLopez/carta/actions/runs/52688563097/job/163059614071), [rojo](https://github.com/KlvinLopez/carta/actions/runs/52752360585/job/163272321957) | un toque pegado a lo que se pidió, que acaba de llegar, no hace nada: 132 ms cerró · 183 ms cerró · 255 ms cerró |
| [iPhone · control: en el iPhone chico, los renglones llegan y nadie vuelve a medir](https://github.com/KlvinLopez/carta/actions/runs/52705085458/job/163113848511)<br>Antes: [verde](https://github.com/KlvinLopez/carta/actions/runs/52670879917/job/163002047055), [rojo](https://github.com/KlvinLopez/carta/actions/runs/52703279830/job/163108050978) | y «Entrar a la mesa»: 0 de 5<br>que contesta al primer toque, sin deslizar ni guardar el teclado: 0 de 5 |
| [iPhone · control: el desliz, sin compensar](https://github.com/KlvinLopez/carta/actions/runs/52692936253/job/163074236675)<br>Antes: [verde](https://github.com/KlvinLopez/carta/actions/runs/52670792684/job/163001733822), [verde](https://github.com/KlvinLopez/carta/actions/runs/52680206793/job/163032586919), [rojo](https://github.com/KlvinLopez/carta/actions/runs/52688563097/job/163059879072) | con la lista quieta, ni «Atender» ni lo que se lee se mueven más de 2 px: «Atender» 0 px y lo leído 84 px; la página creció 410 px |
| [Android · control: el desliz, sin compensar](https://github.com/KlvinLopez/carta/actions/runs/52748451175/job/163259165159)<br>Antes: [verde](https://github.com/KlvinLopez/carta/actions/runs/52670792684/job/163001415098), [verde](https://github.com/KlvinLopez/carta/actions/runs/52676930159/job/163021487162), [verde](https://github.com/KlvinLopez/carta/actions/runs/52680206793/job/163032269498), [verde](https://github.com/KlvinLopez/carta/actions/runs/52688563097/job/163059614294) | lo que se leía no salta: acaba a menos de media comanda de donde habría acabado sin los pedidos: sin pedidos subió 222.8 · 307.4 · 325.3 · 320.7 · 288 px; con ellos -41.8 px · -46.8 px · -23.9 px; entre medianas, 349 px de 207<br>lo que entra no para la lista: sigue al menos la mitad de lo que le faltaba sin los pedidos: a los 71 ms siguió 269 px de 301 · a los 40 ms siguió -23 px de 321 · a los 82 ms siguió -12 px de 301<br>con el dedo puesto entra un pedido y lo que está debajo sigue al dedo: se separó 327 · 323 · 326 px<br>con la lista quieta, ni «Atender» ni lo que se lee se mueven más de 2 px: «Atender» 0 px y lo leído 85.6 px; la página creció 413 px |
| [iPhone · control: «Atender» recién movido, sin la guarda](https://github.com/KlvinLopez/carta/actions/runs/52698359461/job/163091952827)<br>Antes: [verde](https://github.com/KlvinLopez/carta/actions/runs/52672843303/job/163008361679) | un toque donde estaba «Atender», justo cuando entra otro pedido de la mesa, no atiende nada: «Atender» se movió -326 px (la página creció 326 px) y en su sitio quedó «Atender» del pedido 2; 259 ms atendió · 493 ms atendió |
| [Android · control: «Atender» recién movido, sin la guarda](https://github.com/KlvinLopez/carta/actions/runs/52688563097/job/163059614110)<br>Antes: [verde](https://github.com/KlvinLopez/carta/actions/runs/52672843303/job/163008088372) | un toque donde estaba «Atender», justo cuando entra otro pedido de la mesa, no atiende nada: «Atender» se movió -326.9 px (la página creció 327 px) y en su sitio quedó «Atender» del pedido 2; 67 ms atendió · 203 ms atendió |
| [Android · control: «Agotado», con la hoja corriéndose al soltar el campo](https://github.com/KlvinLopez/carta/actions/runs/52748451175/job/163259165136)<br>Antes: [verde](https://github.com/KlvinLopez/carta/actions/runs/52670792684/job/163001415091), [verde](https://github.com/KlvinLopez/carta/actions/runs/52688563097/job/163059614122) | con el teclado abierto, el primer toque en un nombre abre su ficha y sólo la suya: 0 de 3 |
| [iPhone · control: la tarjeta, sin compensar](https://github.com/KlvinLopez/carta/actions/runs/52695170151/job/163081665684)<br>Antes: [verde](https://github.com/KlvinLopez/carta/actions/runs/52670792684/job/163001733771) | la tarjeta de los avisos llega sin mover las mesas que se veían: 12 mesas a la vista; alguna dejó de verse<br>un toque en una mesa justo cuando llega la tarjeta no cae en su botón ni abre nada: 398 ms abrió «Cómo ponerla» · 268 ms abrió «Cómo ponerla» |
| [Android · control: la tarjeta, sin compensar](https://github.com/KlvinLopez/carta/actions/runs/52752360585/job/163272321968)<br>Antes: [verde](https://github.com/KlvinLopez/carta/actions/runs/52670792684/job/163001415204), [verde](https://github.com/KlvinLopez/carta/actions/runs/52688563097/job/163059614248) | la tarjeta de los avisos llega sin mover las mesas que se veían: 14 mesas a la vista; alguna dejó de verse<br>un toque en una mesa justo cuando llega la tarjeta no cae en su botón ni abre nada: 163 ms pidió el permiso · 200 ms pidió el permiso |
| [Android · control: la nota, sin guardarla](https://github.com/KlvinLopez/carta/actions/runs/52688563097/job/163059614055)<br>Antes: [verde](https://github.com/KlvinLopez/carta/actions/runs/51913401224/job/160503709846), [verde](https://github.com/KlvinLopez/carta/actions/runs/51978681887/job/160709938981), [rojo](https://github.com/KlvinLopez/carta/actions/runs/52014073891/job/160822996056), [verde](https://github.com/KlvinLopez/carta/actions/runs/52020426013/job/160843317641) | cerrando antes el teclado (control), la nota llega: 0 de 5<br>sin cerrar el teclado, la nota llega: 0 de 5 |
| [Android · control: el mesero, sin avisos ni sonido](https://github.com/KlvinLopez/carta/actions/runs/52688563097/job/163059614245)<br>Antes: [verde](https://github.com/KlvinLopez/carta/actions/runs/51910000737/job/160492909719), [verde](https://github.com/KlvinLopez/carta/actions/runs/51911289309/job/160497024570), [verde](https://github.com/KlvinLopez/carta/actions/runs/51912549470/job/160501062475), [verde](https://github.com/KlvinLopez/carta/actions/runs/52014073891/job/160822996000) | la comanda se ve en 1 segundo o menos: 3.31 s · 3.60 s · 3.65 s · 3.69 s · 3.70 s<br>y suena una sola vez, en 1 segundo o menos: no · no · no · no · no |
| [Android · control: una mesa sin movimiento, sin sonido](https://github.com/KlvinLopez/carta/actions/runs/52688563097/job/163059614277)<br>Antes: [verde](https://github.com/KlvinLopez/carta/actions/runs/51992697331/job/160754441902), [verde](https://github.com/KlvinLopez/carta/actions/runs/52014073891/job/160822996006) | la mesa quieta suena una sola vez: no sonó |
| [Android · control: la mesa, sin avisos](https://github.com/KlvinLopez/carta/actions/runs/52688563097/job/163059614156)<br>Antes: [rojo](https://github.com/KlvinLopez/carta/actions/runs/51913440135/job/160503886438), [verde](https://github.com/KlvinLopez/carta/actions/runs/51914462274/job/160507110390), [verde](https://github.com/KlvinLopez/carta/actions/runs/51915108338/job/160509141133), [verde](https://github.com/KlvinLopez/carta/actions/runs/51915397814/job/160510062459), [verde](https://github.com/KlvinLopez/carta/actions/runs/52014073891/job/160822996017) | lo que agrega otro se ve en 1 segundo o menos: 0.54 s · 2.05 s · 2.10 s · 2.20 s · 2.31 s<br>el mesero ve la comanda en 1 segundo o menos: 4.63 s · 4.14 s<br>el comensal ve que su ronda está en cocina en 1 segundo o menos: 6.90 s · no |
| [Android · control: cambiarse, sin pedir el cambio](https://github.com/KlvinLopez/carta/actions/runs/52688563097/job/163059614189)<br>Antes: [verde](https://github.com/KlvinLopez/carta/actions/runs/51909777815/job/160492196479), [verde](https://github.com/KlvinLopez/carta/actions/runs/51911289309/job/160497024544), [verde](https://github.com/KlvinLopez/carta/actions/runs/52014073891/job/160822996052) | «Cambiarme a esta mesa» lo cambió 5 de 5 veces: 0 de 5; ahora está en la 1 |
| [Android · control: el panel, sin avisos](https://github.com/KlvinLopez/carta/actions/runs/52688563097/job/163059614324)<br>Antes: [verde](https://github.com/KlvinLopez/carta/actions/runs/51978681887/job/160709938912), [verde](https://github.com/KlvinLopez/carta/actions/runs/52014073891/job/160822996050) | la comanda aparece sola en Pedidos en 1 segundo o menos: 2.20 s · 3.94 s · 3.94 s · 4.07 s · 3.95 s |
| [Android · control: los avisos, con el worker mudo](https://github.com/KlvinLopez/carta/actions/runs/52688563097/job/163059614243)<br>Antes: [verde](https://github.com/KlvinLopez/carta/actions/runs/51912549470/job/160501062464), [verde](https://github.com/KlvinLopez/carta/actions/runs/52014073891/job/160822996054) | el panel dice «Activado»: la de prueba llegó por Google, se enseñó y mandó su acuse: Avisos  Si una comanda lleva 10 minutos sin atender, avisamos a tu personal. Si pasa de 25 minutos, a ti (a los 10 si nadie del personal lo recibe).  No nos llegó la confirmación. Prueba otra vez.  Activar en este teléfono Android Falta que confirme. Todavía no recibe avisos. Quitar Android Falta que confirme. Todavía no recibe avisos. Quitar Conectar un iPhone<br>en uso: llega en menos de un minuto: no llegó · no llegó · no llegó · no llegó · no llegó<br>bloqueado: llega en menos de un minuto: no llegó · no llegó · no llegó · no llegó · no llegó<br>Chrome cerrado y bloqueado: llega en menos de un minuto: no llegó · no llegó · no llegó · no llegó · no llegó<br>sueño ligero: no llega, y sale en cuanto el teléfono despierta (es un límite de Chrome): dormido, 0 de 5; al despertar, tampoco<br>sueño profundo: no llega, y sale en cuanto el teléfono despierta (es un límite de Chrome): dormido, 0 de 5; al despertar, tampoco<br>sueño profundo, con Chrome sin límite de batería: llega en menos de 4 minutos: no llegó · no llegó · no llegó · no llegó · no llegó<br>tras «Salir» ese teléfono ya no está en la lista: 1 en la lista |
| [Android · control: el ícono del personal, con el manifiesto de la carta](https://github.com/KlvinLopez/carta/actions/runs/52748451175/job/163259165172) | el ícono queda en la pantalla de inicio con el nombre «Personal»: «Carta»<br>el ícono abre la entrada del personal, sin la barra de Chrome: / · standalone true |

<!-- /tabla:controles -->

- **El teclado y la hoja** tienen por control el código de antes de cada arreglo, que sale en rojo en la tabla de arriba.
- **La cámara** lo lleva dentro: con otro QR colgado enfrente, Carta no escribe nada.
- **Sin control con Carta rota:** `ios-personal`, `ios-avisos`, `ios-recarga` y `android-recarga`. Las del ícono sí salieron en rojo con el código de antes de T-4.159, y ése es su control; en lo demás, un verde dice que el paso se pudo hacer, no que la prueba notaría una falla de Carta.
- **El ícono en Android** (`android-icono`) lleva el suyo: Carta enlazando el manifiesto de la carta.

### La campana del mesero en Android

El grabador del emulador entrega el sonido tarde, así que se anotan las dos horas de cada comanda, contadas desde que se confirmó: cuándo pidió la página el tono (lo dice Chrome) y cuándo lo oyó el grabador. El plazo de 1 segundo (el entregable de la Fase 3 y el paso a mano de [`ensayo.md`](../piloto/ensayo.md): «el mesero oye la comanda en ≤ 1 s») no cambió. Desde la vuelta de la v0.3.0, el guion lo mide hasta que la página pide el tono, y la grabación sigue comprobando que suena una sola vez. Las filas de la tabla «Lo que comprobó» de corridas anteriores a ese cambio dan la hora del grabador.

<!-- tabla:campanas -->

| Corrida | Comandas | La página pidió el tono | Grabadas una vez | Pidió el tono a los | Se grabó a los |
|---|---|---|---|---|---|
| [Android · el teléfono del mesero](https://github.com/KlvinLopez/carta/actions/runs/52020426013/job/160843317613) | 5 | 5 | 5 | 0.08 a 0.47 s | 0.49 a 0.93 s |
| [Android · el teléfono del mesero](https://github.com/KlvinLopez/carta/actions/runs/52688563097/job/163059614256) | 5 | 5 | 5 | 0.03 a 0.12 s | 0.50 a 0.58 s |
| [Android · el teléfono del mesero, otra vez](https://github.com/KlvinLopez/carta/actions/runs/52020426013/job/160843317652) | 5 | 5 | 5 | 0.07 a 0.54 s | 0.49 a 1.03 s |
| [Android · cada comanda se ve y suena, emulador 1 de 8](https://github.com/KlvinLopez/carta/actions/runs/52023667276/job/160853661047) | 5 | 5 | 5 | 0.06 a 0.11 s | 0.54 a 0.61 s |
| [Android · cada comanda se ve y suena, emulador 2 de 8](https://github.com/KlvinLopez/carta/actions/runs/52023667276/job/160853661165) | 5 | 5 | 5 | 0.08 a 0.44 s | 0.59 a 0.92 s |
| [Android · cada comanda se ve y suena, emulador 3 de 8](https://github.com/KlvinLopez/carta/actions/runs/52023667276/job/160853661016) | 5 | 5 | 5 | 0.06 a 0.39 s | 0.51 a 0.83 s |
| [Android · cada comanda se ve y suena, emulador 4 de 8](https://github.com/KlvinLopez/carta/actions/runs/52023667276/job/160853661420) | 5 | 5 | 5 | 0.04 a 0.74 s | 0.46 a 1.22 s |
| [Android · cada comanda se ve y suena, emulador 5 de 8](https://github.com/KlvinLopez/carta/actions/runs/52023667276/job/160853661116) | 5 | 5 | 5 | 0.08 a 0.45 s | 0.51 a 0.89 s |
| [Android · cada comanda se ve y suena, emulador 6 de 8](https://github.com/KlvinLopez/carta/actions/runs/52023667276/job/160853661114) | 5 | 5 | 5 | 0.11 a 0.45 s | 0.57 a 0.90 s |
| [Android · cada comanda se ve y suena, emulador 7 de 8](https://github.com/KlvinLopez/carta/actions/runs/52023667276/job/160853661048) | 5 | 5 | 5 | 0.08 a 0.66 s | 0.52 a 1.16 s |
| [Android · cada comanda se ve y suena, emulador 8 de 8](https://github.com/KlvinLopez/carta/actions/runs/52023667276/job/160853661117) | 5 | 5 | 5 | 0.07 a 0.54 s | 0.52 a 1.01 s |

El grabador del emulador oyó cada tono después de que la página lo pidió: mediana de 455 ms, de 402 a 525 (55 campanas).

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
| [iPhone · la nota](https://github.com/KlvinLopez/carta/actions/runs/52705085458/job/163113848510) | ninguna de 5 | ninguna de 5 |
| [iPhone · la nota, en iOS 18](https://github.com/KlvinLopez/carta/actions/runs/52020426013/job/160843586560) | 3 de 5 (desde la 5.ª) | ninguna de 5 |
| [iPhone · la nota, en iOS 18](https://github.com/KlvinLopez/carta/actions/runs/52707868802/job/163122936068) | ninguna de 5 | ninguna de 5 |
| [iPhone · «Pedir otra vez» con la hoja abierta, 26 veces](https://github.com/KlvinLopez/carta/actions/runs/52028740834/job/160869993864) | 10 de 13 (desde la 7.ª) | ninguna de 13 |
| [iPhone · «Pedir otra vez» con la hoja abierta, 26 veces, en iOS 18](https://github.com/KlvinLopez/carta/actions/runs/52028740834/job/160869993878) | 11 de 13 (desde la 5.ª) | ninguna de 13 |
| [Android · la nota](https://github.com/KlvinLopez/carta/actions/runs/52020426013/job/160843317653) | ninguna de 5 | ninguna de 5 |
| [Android · la nota](https://github.com/KlvinLopez/carta/actions/runs/52688563097/job/163059614196) | ninguna de 5 | ninguna de 5 |

<!-- /tabla:deslizada -->

### Las cinco comprobaciones de T-4.139

Son de cambios unidos después de la vuelta del 27 de diciembre, que sólo se habían visto en un navegador de computadora. Lo que midió cada una está en la tabla «Lo que comprobó» y su control en «Los controles».

| Qué | Trabajos | En qué no corre, y por qué | Control |
|---|---|---|---|
| Un pedido entra mientras el dedo desliza (T-4.128) | `android-deslice`, `ios-deslice`, `ios-deslice-18` | En iPhone, la inercia y el dedo puesto se miden sin juzgarse: es un límite conocido (abajo) | `android-deslice-roto`, `ios-deslice-roto`: sin la compensación |
| El toque pegado en «Mi orden» (T-4.131) | `android-pegado`, `ios-pegado` | iOS 18: el encargo no lo pide | `android-pegado-roto`, `ios-pegado-roto`: sin la guarda |
| Un nombre en «Agotado» con el teclado abierto (T-4.83) | `android-agotado` | iPhone: el encargo lo pide sólo en Android | `android-agotado-roto`: la hoja se corre al soltar el campo |
| La tarjeta de los avisos en «Mesas» (T-4.71) | `android-tarjeta`, `ios-tarjeta` | iOS 18: el encargo no lo pide | `android-tarjeta-roto`, `ios-tarjeta-roto`: sin compensar |
| La hoja para unirse, con los textos legales publicados (T-4.114) | `ios-teclado-textos`, `ios-teclado-textos-18`, `ios-teclado-textos-chico` | Android: el encargo lo pide sólo en iPhone | `ios-teclado-textos-roto`: los renglones llegan y nadie vuelve a medir |

**Las dos corridas de una comprobación no siempre son del mismo guion:** se fue corrigiendo entre una y otra, y la ronda de revisión cambió después cómo se anota la falta de datos.

**Lo que estas comprobaciones no dicen.** La de los textos legales sólo la vigila el iPhone chico: en el iPhone 17 y el 16, con Carta rota, da lo mismo que sin romper (el guion salió en verde con Carta rota: [el trabajo](https://github.com/KlvinLopez/carta/actions/runs/52668212971/job/162993196153)), así que ahí es una observación. La recarga con el QR del mesero (`ios-recarga`, `android-recarga`) no tiene control desde que se arregló: su control era el propio fallo.

**La tanda de la ronda de revisión** ([corrida 52748451175](https://github.com/KlvinLopez/carta/actions/runs/52748451175)) corrió sobre `98e39a83`, con el producto de `440df260`; el ícono, sobre `ecfe6c62`, la rama de T-4.159. Con `440df260` el control de «Mi orden» ya no rompía nada, porque T-4.142 movió la guarda ([el trabajo](https://github.com/KlvinLopez/carta/actions/runs/52752360585/job/163272321957)); corregido, vuelve a caer [en Android y en iPhone](https://github.com/KlvinLopez/carta/actions/runs/52753887941).

#### Límite conocido: en iPhone, un pedido que entra para la lista

Lo que [T-4.128](../plan/04_Fases_y_Tareas.md) hace para que lo que se lee no salte funciona en Android y sólo a medias en el iPhone:

- **La lista que se desliza sola se detiene** con cada pedido que entra.
- **Con el dedo puesto, no hace nada:** lo que se lee se va hacia abajo lo que creció la página.
- **Con la lista quieta sí funciona**, en los dos.

La causa es la misma en los dos primeros: para compensar, Carta desplaza la página (`window.scrollBy`), y Safari de iOS corta con eso la inercia y no lo aplica mientras el dedo está puesto. Se decidió no cambiar el código (maestra A, 30 de diciembre de 2026). Las medidas del iPhone se quedan en cada vuelta, sin juzgarse, para que se note si empeora. Las cifras de referencia salen de las trazas de cada vuelta:

<!-- tabla:referencias -->

| Medida | Lo que salió |
|---|---|
| [iPhone · medición: la inercia cuando entran pedidos](https://github.com/KlvinLopez/carta/actions/runs/52683070990/job/163042033143) | Con tres pedidos, en las 3 de 5 vueltas en que a la lista aún le faltaba tramo: siguió 17 a 36 px de 204 a 350. Con el dedo puesto, lo leído se fue 389 px (mediana; cada vuelta: 389, 388, 0, 389, 389). |
| [iPhone · iOS 18: medición de la inercia cuando entran pedidos](https://github.com/KlvinLopez/carta/actions/runs/52683070990/job/163042040850) | Con tres pedidos, en las 5 de 5 vueltas en que a la lista aún le faltaba tramo: siguió 49 a 74 px de 142 a 668. Con el dedo puesto, lo leído se fue 407 px (mediana; cada vuelta: 407, 408, 407, 407, 344). |
| [Android · medición: la inercia cuando entran pedidos](https://github.com/KlvinLopez/carta/actions/runs/52683070990/job/163041725530) | Con tres pedidos, en las 5 de 5 vueltas en que a la lista aún le faltaba tramo: siguió 299 a 335 px de 324 a 338. Con el dedo puesto, lo leído se fue -1 px (mediana; cada vuelta: -1, 2, 0, -2, -1). |
| [iPhone · temporal: animaciones de 1 ms en Safari](https://github.com/KlvinLopez/carta/actions/runs/52714921565/job/163146542574) | De visible a `visibility: hidden`, con demora y 1 ms: quedaron a la vista 715 de 1000 (avance al acabar: 0.9999999999998899). La ayuda de Carta, que va al revés: como viene, 10 de 10; con Reducir movimiento, 9 de 10. |
| [iPhone · temporal: animaciones de 1 ms en Safari, iOS 18](https://github.com/KlvinLopez/carta/actions/runs/52714921565/job/163146542611) | De visible a `visibility: hidden`, con demora y 1 ms: quedaron a la vista 715 de 1000 (avance al acabar: 0.9999999999998899). La ayuda de Carta, que va al revés: como viene, 10 de 10; con Reducir movimiento, 10 de 10. |

<!-- /tabla:referencias -->

La fila de las animaciones es una medida aparte: una animación de 1 ms con demora que acaba en `visibility: hidden` puede quedarse a la vista, porque su avance no llega a 1. Carta no tiene ninguna así.

**Dato por conseguir:** la misma prueba en un iPhone de verdad, con pedidos entrando mientras el dedo desliza.

#### Cómo se supo que la comprobación de la inercia servía

La primera versión sólo miraba dónde acababa la lista, y salió en verde en el iPhone con la inercia cortada: el margen era de 173 px y el corte se escondía dentro. La regla que la sustituye mira cuadro por cuadro cuánto siguió la lista después de entrar el pedido, contra lo que le faltaba sin pedidos. Sobre los cuadros ya grabados dio: con Carta tal cual, entre 0.07 y 0.18 en iPhone (cortada) y entre 0.97 y 1.05 en Android (entera); y en el iPhone sin la compensación, cerca de 1.

### La vuelta del 30 de diciembre, frente a la del 27

Todas las pruebas de la vuelta del 27, repetidas sobre lo unido después de la v0.3.0. El producto es el mismo en todas: `app/` y `frontend/` de `18e44065`, cuya CI salió con 10 de 11 ([el trabajo en rojo](https://github.com/KlvinLopez/carta/actions/runs/52686460069/job/163052646690), de un guion del navegador, lo tiene la maestra). Un trabajo se repitió como mucho una vez con el mismo guion; con más corridas, el guion cambió entre una y otra. De los rojos del 27, qué era cada uno está en [04 §11](../plan/04_Fases_y_Tareas.md), fila del 27 de diciembre.

<!-- tabla:vuelta -->

El 27 de diciembre: 25 en verde y 10 en rojo de 35. El 30: 34 en verde y 1 en rojo.

| Prueba | 27 de diciembre | 30 de diciembre (la última) | Cada corrida del 30 | Dueño del rojo de hoy |
|---|---|---|---|---|
| iPhone · el teclado y las seis cifras | [**Rojo**](https://github.com/KlvinLopez/carta/actions/runs/52014073891/job/160823244593) | [Verde](https://github.com/KlvinLopez/carta/actions/runs/52703279830/job/163108050862) | [verde](https://github.com/KlvinLopez/carta/actions/runs/52703279830/job/163108050862) | — |
| iPhone · el teclado y las seis cifras, en iOS 18 | [Verde](https://github.com/KlvinLopez/carta/actions/runs/52014073891/job/160823244550) | [Verde](https://github.com/KlvinLopez/carta/actions/runs/52703279830/job/163108050858) | [verde](https://github.com/KlvinLopez/carta/actions/runs/52703279830/job/163108050858) | — |
| iPhone · la nota | [**Rojo**](https://github.com/KlvinLopez/carta/actions/runs/52014073891/job/160823244562) | [Verde](https://github.com/KlvinLopez/carta/actions/runs/52705085458/job/163113848510) | [verde](https://github.com/KlvinLopez/carta/actions/runs/52705085458/job/163113848510) | — |
| iPhone · control: la nota, sin guardarla | [**Rojo**](https://github.com/KlvinLopez/carta/actions/runs/52014073891/job/160823244563) | [Verde](https://github.com/KlvinLopez/carta/actions/runs/52705085458/job/163113848493) | [verde](https://github.com/KlvinLopez/carta/actions/runs/52705085458/job/163113848493) | — |
| iPhone · la nota, en iOS 18 | [**Rojo**](https://github.com/KlvinLopez/carta/actions/runs/52014073891/job/160823244558) | [Verde](https://github.com/KlvinLopez/carta/actions/runs/52707868802/job/163122936068) | [verde](https://github.com/KlvinLopez/carta/actions/runs/52707868802/job/163122936068) | — |
| iPhone · deslizar una hoja abierta | [**Rojo**](https://github.com/KlvinLopez/carta/actions/runs/52014073891/job/160823244510) | [Verde](https://github.com/KlvinLopez/carta/actions/runs/52713562139/job/163141889055) | [rojo](https://github.com/KlvinLopez/carta/actions/runs/52707868802/job/163122935946), [verde](https://github.com/KlvinLopez/carta/actions/runs/52713562139/job/163141889055) | — |
| iPhone · deslizar una hoja abierta, en iOS 18 | [**Rojo**](https://github.com/KlvinLopez/carta/actions/runs/52014073891/job/160823244553) | [Verde](https://github.com/KlvinLopez/carta/actions/runs/52713562139/job/163141889063) | [rojo](https://github.com/KlvinLopez/carta/actions/runs/52707868802/job/163122935988), [verde](https://github.com/KlvinLopez/carta/actions/runs/52713562139/job/163141889063) | — |
| iPhone · control: deslizar una hoja, con el fondo suelto | [Verde](https://github.com/KlvinLopez/carta/actions/runs/52014073891/job/160823244620) | [Verde](https://github.com/KlvinLopez/carta/actions/runs/52713562139/job/163141889088) | [verde](https://github.com/KlvinLopez/carta/actions/runs/52713562139/job/163141889088) | — |
| iPhone · el ícono del personal y «Usar este teléfono» | [**Rojo**](https://github.com/KlvinLopez/carta/actions/runs/52014073891/job/160823244555) | [**Rojo**](https://github.com/KlvinLopez/carta/actions/runs/52741805992/job/163237165153) | [verde](https://github.com/KlvinLopez/carta/actions/runs/52722213729/job/163171080871), [rojo](https://github.com/KlvinLopez/carta/actions/runs/52724958377/job/163180406749), [rojo](https://github.com/KlvinLopez/carta/actions/runs/52735880969/job/163217375047), [rojo](https://github.com/KlvinLopez/carta/actions/runs/52737988915/job/163224377215), [rojo](https://github.com/KlvinLopez/carta/actions/runs/52741805992/job/163237165153) | Carta: el ícono puesto desde la entrada del personal abre la portada de quien come. Lo arregla [T-4.159](../plan/04_Fases_y_Tareas.md) («el ícono guarda la app del personal», «el ícono abre la entrada del personal», «en la segunda visita, con el worker, el ícono guarda la app del personal») |
| iPhone · una mesa, y el mesero en un navegador | [Verde](https://github.com/KlvinLopez/carta/actions/runs/52014073891/job/160823244565) | [Verde](https://github.com/KlvinLopez/carta/actions/runs/52731614732/job/163202832733) | [rojo](https://github.com/KlvinLopez/carta/actions/runs/52722213729/job/163171080830), [verde](https://github.com/KlvinLopez/carta/actions/runs/52731614732/job/163202832733) | — |
| iPhone · control: la mesa, sin avisos | [Verde](https://github.com/KlvinLopez/carta/actions/runs/52014073891/job/160823244602) | [Verde](https://github.com/KlvinLopez/carta/actions/runs/52731614732/job/163202832706) | [rojo](https://github.com/KlvinLopez/carta/actions/runs/52722213729/job/163171080863), [verde](https://github.com/KlvinLopez/carta/actions/runs/52731614732/job/163202832706) | — |
| iPhone · el panel del dueño | [Verde](https://github.com/KlvinLopez/carta/actions/runs/52014073891/job/160823244607) | [Verde](https://github.com/KlvinLopez/carta/actions/runs/52722213729/job/163171080794) | [verde](https://github.com/KlvinLopez/carta/actions/runs/52722213729/job/163171080794) | — |
| iPhone · control: el panel, sin avisos | [Verde](https://github.com/KlvinLopez/carta/actions/runs/52014073891/job/160823244549) | [Verde](https://github.com/KlvinLopez/carta/actions/runs/52724958377/job/163180406760) | [verde](https://github.com/KlvinLopez/carta/actions/runs/52724958377/job/163180406760) | — |
| iPhone · cambiarse de mesa | [Verde](https://github.com/KlvinLopez/carta/actions/runs/52014073891/job/160823244557) | [Verde](https://github.com/KlvinLopez/carta/actions/runs/52724958377/job/163180406699) | [verde](https://github.com/KlvinLopez/carta/actions/runs/52724958377/job/163180406699) | — |
| iPhone · control: cambiarse, sin pedir el cambio | [Verde](https://github.com/KlvinLopez/carta/actions/runs/52014073891/job/160823244554) | [Verde](https://github.com/KlvinLopez/carta/actions/runs/52741805992/job/163237165152) | [verde](https://github.com/KlvinLopez/carta/actions/runs/52741805992/job/163237165152) | — |
| iPhone · el teléfono del mesero | [Verde](https://github.com/KlvinLopez/carta/actions/runs/52014073891/job/160823244576) | [Verde](https://github.com/KlvinLopez/carta/actions/runs/52737988915/job/163224377270) | [verde](https://github.com/KlvinLopez/carta/actions/runs/52737988915/job/163224377270) | — |
| iPhone · control: el mesero, sin avisos ni sonido | [Verde](https://github.com/KlvinLopez/carta/actions/runs/52014073891/job/160823244731) | [Verde](https://github.com/KlvinLopez/carta/actions/runs/52740153875/job/163231587502) | [verde](https://github.com/KlvinLopez/carta/actions/runs/52740153875/job/163231587502) | — |
| iPhone · una mesa sin movimiento | [Verde](https://github.com/KlvinLopez/carta/actions/runs/52014073891/job/160823244660) | [Verde](https://github.com/KlvinLopez/carta/actions/runs/52740153875/job/163231587436) | [verde](https://github.com/KlvinLopez/carta/actions/runs/52740153875/job/163231587436) | — |
| iPhone · Carta Avisos y su ícono | [Verde](https://github.com/KlvinLopez/carta/actions/runs/52014073891/job/160823244656) | [Verde](https://github.com/KlvinLopez/carta/actions/runs/52692936253/job/163074236620) | [verde](https://github.com/KlvinLopez/carta/actions/runs/52692936253/job/163074236620) | — |
| Android · el teclado y las seis cifras | [Verde](https://github.com/KlvinLopez/carta/actions/runs/52014073891/job/160822996133) | [Verde](https://github.com/KlvinLopez/carta/actions/runs/52688563097/job/163059614103) | [verde](https://github.com/KlvinLopez/carta/actions/runs/52688563097/job/163059614103) | — |
| Android · la nota | [Verde](https://github.com/KlvinLopez/carta/actions/runs/52014073891/job/160822996002) | [Verde](https://github.com/KlvinLopez/carta/actions/runs/52688563097/job/163059614196) | [verde](https://github.com/KlvinLopez/carta/actions/runs/52688563097/job/163059614196) | — |
| Android · control: la nota, sin guardarla | [**Rojo**](https://github.com/KlvinLopez/carta/actions/runs/52014073891/job/160822996056) | [Verde](https://github.com/KlvinLopez/carta/actions/runs/52688563097/job/163059614055) | [verde](https://github.com/KlvinLopez/carta/actions/runs/52688563097/job/163059614055) | — |
| Android · el teléfono del mesero | [**Rojo**](https://github.com/KlvinLopez/carta/actions/runs/52014073891/job/160822996016) | [Verde](https://github.com/KlvinLopez/carta/actions/runs/52688563097/job/163059614256) | [verde](https://github.com/KlvinLopez/carta/actions/runs/52688563097/job/163059614256) | — |
| Android · control: el mesero, sin avisos ni sonido | [Verde](https://github.com/KlvinLopez/carta/actions/runs/52014073891/job/160822996000) | [Verde](https://github.com/KlvinLopez/carta/actions/runs/52688563097/job/163059614245) | [verde](https://github.com/KlvinLopez/carta/actions/runs/52688563097/job/163059614245) | — |
| Android · una mesa sin movimiento | [Verde](https://github.com/KlvinLopez/carta/actions/runs/52014073891/job/160822996087) | [Verde](https://github.com/KlvinLopez/carta/actions/runs/52688563097/job/163059614296) | [verde](https://github.com/KlvinLopez/carta/actions/runs/52688563097/job/163059614296) | — |
| Android · control: una mesa sin movimiento, sin sonido | [Verde](https://github.com/KlvinLopez/carta/actions/runs/52014073891/job/160822996006) | [Verde](https://github.com/KlvinLopez/carta/actions/runs/52688563097/job/163059614277) | [verde](https://github.com/KlvinLopez/carta/actions/runs/52688563097/job/163059614277) | — |
| Android · una mesa con dos teléfonos a la vez | [Verde](https://github.com/KlvinLopez/carta/actions/runs/52014073891/job/160822996034) | [Verde](https://github.com/KlvinLopez/carta/actions/runs/52692936253/job/163073922861) | [rojo](https://github.com/KlvinLopez/carta/actions/runs/52688563097/job/163059614204), [verde](https://github.com/KlvinLopez/carta/actions/runs/52692936253/job/163073922861) | — |
| Android · control: la mesa, sin avisos | [Verde](https://github.com/KlvinLopez/carta/actions/runs/52014073891/job/160822996017) | [Verde](https://github.com/KlvinLopez/carta/actions/runs/52688563097/job/163059614156) | [verde](https://github.com/KlvinLopez/carta/actions/runs/52688563097/job/163059614156) | — |
| Android · cambiarse de mesa | [Verde](https://github.com/KlvinLopez/carta/actions/runs/52014073891/job/160822995961) | [Verde](https://github.com/KlvinLopez/carta/actions/runs/52688563097/job/163059614176) | [verde](https://github.com/KlvinLopez/carta/actions/runs/52688563097/job/163059614176) | — |
| Android · control: cambiarse, sin pedir el cambio | [Verde](https://github.com/KlvinLopez/carta/actions/runs/52014073891/job/160822996052) | [Verde](https://github.com/KlvinLopez/carta/actions/runs/52688563097/job/163059614189) | [verde](https://github.com/KlvinLopez/carta/actions/runs/52688563097/job/163059614189) | — |
| Android · el panel del dueño | [Verde](https://github.com/KlvinLopez/carta/actions/runs/52014073891/job/160822996009) | [Verde](https://github.com/KlvinLopez/carta/actions/runs/52688563097/job/163059614182) | [verde](https://github.com/KlvinLopez/carta/actions/runs/52688563097/job/163059614182) | — |
| Android · control: el panel, sin avisos | [Verde](https://github.com/KlvinLopez/carta/actions/runs/52014073891/job/160822996050) | [Verde](https://github.com/KlvinLopez/carta/actions/runs/52688563097/job/163059614324) | [verde](https://github.com/KlvinLopez/carta/actions/runs/52688563097/job/163059614324) | — |
| Android · los avisos de la dueña † | [**Rojo**](https://github.com/KlvinLopez/carta/actions/runs/52014073891/job/160822996089) | [Verde](https://github.com/KlvinLopez/carta/actions/runs/52688563097/job/163059614143) | [verde](https://github.com/KlvinLopez/carta/actions/runs/52688563097/job/163059614143) | — |
| Android · control: los avisos, con el worker mudo | [Verde](https://github.com/KlvinLopez/carta/actions/runs/52014073891/job/160822996054) | [Verde](https://github.com/KlvinLopez/carta/actions/runs/52688563097/job/163059614243) | [verde](https://github.com/KlvinLopez/carta/actions/runs/52688563097/job/163059614243) | — |
| Android · la cámara lee el QR | [Verde](https://github.com/KlvinLopez/carta/actions/runs/52014073891/job/160822996008) | [Verde](https://github.com/KlvinLopez/carta/actions/runs/52688563097/job/163059614252) | [verde](https://github.com/KlvinLopez/carta/actions/runs/52688563097/job/163059614252) | — |

† Android · los avisos de la dueña: el límite de espera en sueño profundo pasó de 1 a 4 minutos (T-4.111). Con el criterio del 27, el 30 serían 33 en verde y 2 en rojo.

<!-- /tabla:vuelta -->

**Los rojos del 30 que al repetir salieron en verde**, sobre el mismo producto:

| Trabajo en rojo | Qué pasó | Causa |
|---|---|---|
| [Android, una mesa](https://github.com/KlvinLopez/carta/actions/runs/52688563097/job/163059614204) | La quinta ronda se vio en cocina a los 1.25 s; las otras cuatro, en 0.27 s o menos | Sin causa probada: ese registro no trae la carga de la máquina |
| [iOS 18, el desliz](https://github.com/KlvinLopez/carta/actions/runs/52688563097/job/163059879058) | No apareció «Atender» después de que varios toques fuera de su tramo atendieran pedidos | Sin causa probada; con el mismo guion, la repetición acabó en verde |
| [iOS 26, control del desliz](https://github.com/KlvinLopez/carta/actions/runs/52688563097/job/163059879072) | Se cortó la conexión con Appium (`socket hang up`) | De la herramienta |
| [iPhone chico, control de los renglones](https://github.com/KlvinLopez/carta/actions/runs/52703279830/job/163108050978) | Dos toques en «Unirme a la mesa 2» no llegaron como clic, con la página desplazándose | Sin causa probada |
| [iPhone, una hoja abierta](https://github.com/KlvinLopez/carta/actions/runs/52707868802/job/163122935946) (y [en iOS 18](https://github.com/KlvinLopez/carta/actions/runs/52707868802/job/163122935988)) | El dedo cayó en la barra de Safari y «Cerrar mi orden» no apareció | Del guion, corregido |
| [iPhone, una mesa](https://github.com/KlvinLopez/carta/actions/runs/52722213729/job/163171080830) | Una comanda se vio a los 1.54 s | Probablemente la máquina, sin medir su carga: el servidor local tardó más de lo normal en todo |
| [iPhone, control de la mesa](https://github.com/KlvinLopez/carta/actions/runs/52722213729/job/163171080863) | El teléfono del mesero no enseñó las seis cifras tras tocar «Dar entrada» | Sin causa probada |

### La letra grande, otra vez, frente al 29 de diciembre

La misma sonda que midió [el 29 de diciembre](2026-12-29-letra-grande-en-telefonos.md). Cada celda dice cuántos textos crecieron contra el ajuste de fábrica.

**Con `440df260` la letra se porta igual que el 29:** ningún ajuste del sistema llega a Carta, ni en iPhone ni en Android; el «aA» de Safari y el zoom de Chrome amplían la página entera (×1.5 y ×2.15 a ×2.35; el panel, ×1.82 a ×2.35), y los tres controles hacen lo mismo que entonces. Cambia cuántos textos hay que comparar en cada pantalla (en «Mi orden», 33 contra 27). El único texto de las mesas que «no creció» con el «aA» es un «3» que está dos veces en la pantalla y se emparejaron dos distintos.

<!-- tabla:letra -->

| Teléfono y ajuste | Raíz | Mi orden | Cerrar mi cuenta | Mesas | Panel | Control sin pedirla | Control pidiéndola | Control sin `text-size-adjust` |
|---|---|---|---|---|---|---|---|---|
| [iPhone · la letra grande del iPhone](https://github.com/KlvinLopez/carta/actions/runs/52748451175/job/163259534108), `ios-sistema-xxxl` | 16px | ninguno de 33 | ninguno de 28 | ninguno de 41 | ninguno de 164 | 1 de 5 (×1.00 a ×1.27) | 1 de 5 (×1.00 a ×1.27) | 1 de 5 (×1.00 a ×1.27) |
| [iPhone · la letra grande del iPhone](https://github.com/KlvinLopez/carta/actions/runs/52748451175/job/163259534108), `ios-sistema-accesibilidad-xl` | 16px | ninguno de 33 | ninguno de 28 | ninguno de 41 | ninguno de 164 | 1 de 5 (×1.00 a ×2.23) | 1 de 5 (×1.00 a ×2.23) | 1 de 5 (×1.00 a ×2.23) |
| [iPhone · la letra grande del iPhone](https://github.com/KlvinLopez/carta/actions/runs/52748451175/job/163259534108), `ios-safari-aa` | 16px | 33 de 33 (×1.50 a ×1.50) | 28 de 28 (×1.50 a ×1.50) | 40 de 41 (×0.63 a ×1.50) | 164 de 164 (×1.24 a ×1.50) | 5 de 5 (×1.50 a ×1.50) | 5 de 5 (×1.50 a ×1.50) | 5 de 5 (×1.50 a ×1.50) |
| [iPhone · la letra grande del iPhone, en iOS 18](https://github.com/KlvinLopez/carta/actions/runs/52748451175/job/163259534080), `ios-sistema-xxxl` | 16px | ninguno de 33 | ninguno de 28 | ninguno de 41 | ninguno de 164 | 1 de 5 (×1.00 a ×1.27) | 1 de 5 (×1.00 a ×1.27) | 1 de 5 (×1.00 a ×1.27) |
| [iPhone · la letra grande del iPhone, en iOS 18](https://github.com/KlvinLopez/carta/actions/runs/52748451175/job/163259534080), `ios-sistema-accesibilidad-xl` | 16px | ninguno de 33 | ninguno de 28 | ninguno de 41 | ninguno de 164 | 1 de 5 (×1.00 a ×2.23) | 1 de 5 (×1.00 a ×2.23) | 1 de 5 (×1.00 a ×2.23) |
| [iPhone · la letra grande del iPhone, en iOS 18](https://github.com/KlvinLopez/carta/actions/runs/52748451175/job/163259534080), `ios-safari-aa` | 16px | 33 de 33 (×1.50 a ×1.50) | 28 de 28 (×1.50 a ×1.50) | 40 de 41 (×0.63 a ×1.50) | 164 de 164 (×1.27 a ×1.50) | 5 de 5 (×1.50 a ×1.50) | 5 de 5 (×1.50 a ×1.50) | 5 de 5 (×1.50 a ×1.50) |
| [Android · la letra grande del Android](https://github.com/KlvinLopez/carta/actions/runs/52748451175/job/163259165295), `android-sistema-130` | 16px | ninguno de 33 | ninguno de 28 | ninguno de 37 | ninguno de 164 | ninguno de 5 | ninguno de 5 | 4 de 5 (×1.00 a ×1.31) |
| [Android · la letra grande del Android](https://github.com/KlvinLopez/carta/actions/runs/52748451175/job/163259165295), `android-sistema-200` | 16px | ninguno de 33 | ninguno de 28 | ninguno de 37 | ninguno de 164 | ninguno de 5 | ninguno de 5 | 4 de 5 (×1.00 a ×2.02) |
| [Android · la letra grande del Android](https://github.com/KlvinLopez/carta/actions/runs/52748451175/job/163259165295), `android-chrome-zoom` | 16px | 33 de 33 (×2.15 a ×2.35) | 28 de 28 (×2.15 a ×2.35) | 36 de 37 (×0.96 a ×2.35) | 164 de 164 (×1.82 a ×2.35) | 5 de 5 (×1.75 a ×1.77) | 5 de 5 (×1.75 a ×1.77) | 5 de 5 (×1.75 a ×1.77) |

<!-- /tabla:letra -->

### Cuánto tarda y cuánto cuesta

<!-- tabla:minutos -->

| Prueba | Minutos del trabajo entero | De ellos, el guion | Corridas |
|---|---|---|---|
| iPhone · el ícono del personal, con T-4.159 (aparte) | 13.8 | 7.2 | 1 |
| iPhone · iOS 18: el ícono del personal, con T-4.159 (aparte) | 10.6 | 4.3 | 2 |
| iPhone · el ícono desde una mesa, en la primera visita, con T-4.159 (aparte) | 6.1 | 1.7 | 1 |
| iPhone · iOS 18: el ícono desde una mesa, en la primera visita, con T-4.159 (aparte) | 11.7 | 2.3 | 1 |
| Android · el ícono del personal en la pantalla de inicio, con T-4.159 (aparte) | 4.5 | 1.6 | 1 |
| Android · control: el ícono del personal con el manifiesto de la carta, con T-4.159 (aparte) | 4.7 | 1.6 | 1 |
| iPhone · el teclado y las seis cifras | 10.6 | 3.6 | 4 |
| iPhone · el teclado y las seis cifras, con el arreglo de T-4.104 (aparte) | 16.3 | 4.5 | 1 |
| iPhone · el teclado y las seis cifras, con el arreglo de T-4.104, en iOS 18 (aparte) | 11.2 | 2.8 | 1 |
| iPhone · el teclado y las seis cifras, con el arreglo de T-4.107 (aparte) | 12.1 | 3.7 | 1 |
| iPhone · el teclado y las seis cifras, con el arreglo de T-4.107, en iOS 18 (aparte) | 10.5 | 2.9 | 1 |
| iPhone · el teclado y las seis cifras, en iOS 18 | 6.8 | 2.2 | 3 |
| iPhone · la nota | 18.2 | 9.7 | 12 |
| iPhone · la nota, con el arreglo de T-4.97 (aparte) | 18.5 | 11.7 | 9 |
| iPhone · la nota, con el arreglo de T-4.97, en iOS 18 (aparte) | 17.7 | 11.6 | 1 |
| iPhone · la nota corregida con la red lenta, con el arreglo de T-4.97 (aparte) | 17.6 | 10.3 | 3 |
| iPhone · la nota corregida con la red lenta, con el arreglo de T-4.97, en iOS 18 (aparte) | 17.1 | 9.1 | 3 |
| iPhone · control: la nota corregida con la red lenta, antes del último arreglo de T-4.97 (aparte) | 18.0 | 9.8 | 4 |
| iPhone · control: la nota, sin guardarla | 11.9 | 7.1 | 4 |
| iPhone · la nota, en iOS 18 | 14.4 | 7.9 | 5 |
| iPhone · deslizar una hoja abierta | 27.3 | 20.6 | 6 |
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
| iPhone · deslizar una hoja abierta, en iOS 18 | 28.8 | 20.7 | 5 |
| iPhone · control: deslizar una hoja, con el fondo suelto | 12.2 | 3.9 | 3 |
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
| iPhone · el ícono del personal y «Usar este teléfono» | 16.0 | 7.5 | 11 |
| iPhone · temporal: el ícono del personal, con el arreglo simulado (aparte) | 9.1 | 4.7 | 1 |
| iPhone · una mesa, y el mesero en un navegador | 15.1 | 6.5 | 10 |
| iPhone · una mesa, con el producto de master (1 de 3) (aparte) | 13.8 | 5.5 | 1 |
| iPhone · una mesa, con el producto de master (2 de 3) (aparte) | 10.5 | 4.7 | 1 |
| iPhone · una mesa, con el producto de master (3 de 3) (aparte) | 11.5 | 4.9 | 1 |
| iPhone · una mesa, con la rama de prueba 440df260 (1 de 3) (aparte) | 13.3 | 4.7 | 2 |
| iPhone · una mesa, con la rama de prueba 440df260 (2 de 3) (aparte) | 14.6 | 5.5 | 1 |
| iPhone · una mesa, con la rama de prueba 440df260 (3 de 3) (aparte) | 14.5 | 6.5 | 1 |
| iPhone · control: la mesa, sin avisos | 13.1 | 4.4 | 5 |
| iPhone · control: la mesa sin avisos, con master (1 de 3) (aparte) | 12.4 | 4.7 | 1 |
| iPhone · control: la mesa sin avisos, con master (2 de 3) (aparte) | 12.2 | 4.7 | 1 |
| iPhone · control: la mesa sin avisos, con master (3 de 3) (aparte) | 11.2 | 4.5 | 1 |
| iPhone · el panel del dueño | 7.5 | 2.8 | 9 |
| iPhone · control: el panel, sin avisos | 11.8 | 4.5 | 4 |
| iPhone · cambiarse de mesa | 7.6 | 2.7 | 6 |
| iPhone · control: cambiarse, sin pedir el cambio | 4.8 | 1.4 | 3 |
| iPhone · el teléfono del mesero | 21.8 | 12.7 | 9 |
| iPhone · control: el mesero, sin avisos ni sonido | 12.2 | 3.1 | 4 |
| iPhone · una mesa sin movimiento | 16.5 | 9.2 | 5 |
| iPhone · Carta Avisos y su ícono | 14.4 | 5.1 | 8 |
| iPhone · el toque pegado en «Mi orden» | 11.0 | 3.3 | 2 |
| iPhone · control: el toque pegado, sin la guarda | 8.7 | 2.9 | 3 |
| Android · el toque pegado en «Mi orden» | 4.8 | 1.4 | 4 |
| Android · control: el toque pegado, sin la guarda | 4.2 | 1.4 | 5 |
| iPhone · el teclado, con los renglones legales que llegan tarde | 11.6 | 3.8 | 2 |
| iPhone · iOS 18: el teclado, con los renglones legales | 8.9 | 2.6 | 2 |
| iPhone · iPhone chico: el teclado, con los renglones legales | 10.2 | 3.8 | 2 |
| iPhone · control: en el iPhone chico, los renglones llegan y nadie vuelve a medir | 9.6 | 3.9 | 3 |
| iPhone · el pedido que entra mientras el dedo desliza | 13.0 | 6.6 | 5 |
| iPhone · iOS 18: el pedido que entra mientras el dedo desliza | 13.2 | 8.8 | 7 |
| iPhone · control: el desliz, sin compensar | 10.4 | 5.1 | 4 |
| Android · el pedido que entra mientras el dedo desliza | 6.3 | 3.6 | 8 |
| Android · control: el desliz, sin compensar | 6.5 | 2.8 | 5 |
| iPhone · control: «Atender» recién movido, sin la guarda | 12.5 | 5.0 | 2 |
| Android · control: «Atender» recién movido, sin la guarda | 5.0 | 1.6 | 2 |
| iPhone · recargar tras unirse con el QR del mesero | 10.7 | 4.2 | 3 |
| iPhone · recargar tras unirse con el QR, con el arreglo de T-4.144 (aparte) | 11.3 | 2.8 | 4 |
| iPhone · recargar tras unirse con el QR, con T-4.145 (aparte) | 10.1 | 3.3 | 2 |
| iPhone · iOS 18: recargar tras unirse con el QR, con T-4.145 (aparte) | 7.7 | 2.5 | 2 |
| Android · recargar tras unirse con el QR del mesero | 4.4 | 1.3 | 2 |
| Android · recargar tras unirse con el QR, con el arreglo de T-4.144 (aparte) | 5.3 | 1.5 | 5 |
| Android · recargar tras unirse con el QR, con T-4.145 (aparte) | 4.8 | 2.0 | 2 |
| iPhone · medición: la inercia cuando entran pedidos (aparte) | 13.4 | 6.4 | 1 |
| iPhone · medición: lo mismo, sin la compensación (aparte) | 15.3 | 7.0 | 1 |
| iPhone · iOS 18: medición de la inercia cuando entran pedidos (aparte) | 12.6 | 6.0 | 1 |
| iPhone · iOS 18: medición, sin la compensación (aparte) | 13.5 | 6.8 | 1 |
| Android · medición: la inercia cuando entran pedidos (aparte) | 7.7 | 4.6 | 1 |
| Android · medición: lo mismo, sin la compensación (aparte) | 7.1 | 4.4 | 1 |
| Android · un nombre en «Agotado» con el teclado abierto | 4.2 | 1.4 | 3 |
| Android · control: «Agotado», con la hoja corriéndose al soltar el campo | 3.9 | 1.3 | 3 |
| iPhone · la tarjeta de los avisos en «Mesas» | 6.8 | 2.2 | 5 |
| iPhone · control: la tarjeta, sin compensar | 10.4 | 2.7 | 2 |
| Android · la tarjeta de los avisos en «Mesas» | 4.9 | 1.3 | 3 |
| Android · control: la tarjeta, sin compensar | 3.8 | 1.1 | 3 |
| Android · el teclado y las seis cifras | 4.7 | 1.4 | 4 |
| Android · el teclado y las seis cifras, con el arreglo de T-4.104 (aparte) | 4.6 | 1.4 | 1 |
| Android · la nota | 7.7 | 4.2 | 12 |
| Android · control: la nota, sin guardarla | 6.4 | 3.3 | 5 |
| Android · el teléfono del mesero | 13.6 | 10.7 | 12 |
| Android · el teléfono del mesero, otra vez (aparte) | 14.3 | 10.8 | 2 |
| Android · cada comanda se ve y suena, emulador 1 de 8 (aparte) | 4.3 | 1.1 | 1 |
| Android · cada comanda se ve y suena, emulador 2 de 8 (aparte) | 3.6 | 1.1 | 1 |
| Android · cada comanda se ve y suena, emulador 3 de 8 (aparte) | 3.4 | 1.0 | 1 |
| Android · cada comanda se ve y suena, emulador 4 de 8 (aparte) | 3.8 | 1.1 | 1 |
| Android · cada comanda se ve y suena, emulador 5 de 8 (aparte) | 4.1 | 1.2 | 1 |
| Android · cada comanda se ve y suena, emulador 6 de 8 (aparte) | 4.3 | 1.3 | 1 |
| Android · cada comanda se ve y suena, emulador 7 de 8 (aparte) | 4.6 | 1.2 | 1 |
| Android · cada comanda se ve y suena, emulador 8 de 8 (aparte) | 4.4 | 1.2 | 1 |
| Android · control: el mesero, sin avisos ni sonido | 4.3 | 1.7 | 5 |
| Android · una mesa sin movimiento | 11.1 | 8.1 | 5 |
| Android · control: una mesa sin movimiento, sin sonido | 12.6 | 8.2 | 3 |
| Android · una mesa con dos teléfonos a la vez | 8.8 | 3.3 | 11 |
| Android · control: la mesa, sin avisos | 8.3 | 3.1 | 6 |
| Android · cambiarse de mesa | 4.9 | 1.6 | 4 |
| Android · control: cambiarse, sin pedir el cambio | 4.5 | 1.1 | 4 |
| Android · el panel del dueño | 4.4 | 1.3 | 8 |
| Android · control: el panel, sin avisos | 5.0 | 2.0 | 3 |
| Android · los avisos de la dueña | 30.2 | 25.9 | 15 |
| Android · control: los avisos, con el worker mudo | 9.2 | 5.5 | 3 |
| Android · los avisos con el teléfono quieto 42 minutos (aparte) | 45.7 | 43.7 | 1 |
| Android · los avisos con el teléfono quieto 42 minutos y Chrome sin restricciones (aparte) | 5.1 | 1.4 | 2 |
| Android · la cámara lee el QR | 5.5 | 1.8 | 14 |
| Android · el ícono del personal en la pantalla de inicio (aparte) | 4.1 | 1.5 | 1 |
| Android · control: el ícono del personal, con el manifiesto de la carta | 4.3 | 1.6 | 1 |
| **Una vuelta de todo** | **601** (408 de Mac y 193 de Linux) | | |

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
| D · El ícono del personal en el iPhone | Máquina | Nada. Hoy el ícono abre la portada del comensal, no la entrada del personal: lo arregla T-4.159 | P: `ios-personal` |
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

- **Cuánto tarda una vuelta completa:** cerca de 89 minutos por el reloj, sin que nadie la mire. Son 59 pruebas y 601 minutos de máquina.
- **Cuánto costaría con el repositorio privado (B12):** 27.40 dólares por vuelta. Hoy, nada. Los 12 dólares al mes del plan gratis no alcanzan para una, y de ahí sale también la CI de siempre.
- **La vuelta corta:** todo lo de Android y 9 pruebas de iPhone, 9.17 dólares. Casi todo el costo es de las Mac.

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
