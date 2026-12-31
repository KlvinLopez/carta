# Teléfonos simulados

Prueba Carta en Safari de verdad (dentro del simulador de iOS) y en Chrome de verdad (dentro de un emulador de Android con Google Play), en las máquinas gratis de GitHub, contra una copia local con la semilla. Qué comprueba y qué no puede comprobar está en [`docs/research/2026-12-26-pruebas-sin-telefono.md`](../../docs/research/2026-12-26-pruebas-sin-telefono.md).

## Cómo se corre

- **Con una rama `agente/telefonos-…`**, que es como lo pide una sesión. Una vuelta entera (todo menos lo marcado `aparte`) sobre lo que hay en `master`, sin ningún commit:

  ```bash
  git fetch origin master && git branch agente/telefonos-<nombre> FETCH_HEAD
  git push -u origin agente/telefonos-<nombre>
  ```

  Para correr sólo algo, un commit en esa rama con una línea en el mensaje: `Teléfonos: ios-nota, android-camara`. Los nombres están en `matriz.mjs`; `corta` es una vuelta corta: todo lo de Android y los iPhone que más enseñan. Otra vuelta pide otra rama u otro commit.
  **Cada push a la rama corre otra vuelta,** también el del commit de un informe, y sin esa línea corre **entera**. Para que corra la CI sin gastarla, termina ese commit con un solo trabajo corto (`Teléfonos: android-panel`); `[skip ci]` salta las dos cosas.
- **Contra el código de otra rama**, sin unirla: una entrada en `matriz.mjs` con `rama` (el SHA completo). Se construye y se sirve ese commit, y `producto.mjs` comprueba que sea ése.
- **A mano**, sólo una persona: Actions → Teléfonos simulados → Run workflow, y en «solo», los mismos nombres. A una sesión, GitHub le contesta 403 (comprobado el 26 de diciembre de 2026).
- **En ensayo**, sin teléfono: `ENSAYO=1 CARTA_SALIDA=<carpeta> node pruebas/telefonos/mesa.mjs`, con el Chromium de siempre. Sirve para que el guion no tenga errores tontos antes de gastar una máquina. **No prueba nada de un teléfono.** `CARTA_DIST` usa un build que ya tengas.

GitHub da cinco Macs a la vez: el sexto iPhone espera. **Dos iPhone en una misma Mac no caben:** se probó y ninguno llegó a abrir Safari. La mesa con dos teléfonos corre en dos Android; en el iPhone, el mesero es el Chrome de la Mac.

Cada trabajo deja sus capturas y registros 14 días. **Los ve cualquiera:** todo sale de la semilla, y las llaves nacen y mueren dentro de la corrida. Aun así, `limpiar.mjs` quita de los registros lo que tenga forma de llave antes de publicarlos (las capturas no las toca: el QR y las seis cifras de una mesa que ya no existe sí se ven).

## Qué queda fijo y qué no

| Qué se baja | Cómo se comprueba |
|---|---|
| Las acciones de GitHub | Por su SHA |
| Appium, su controlador del iPhone y Playwright, con todo lo que traen | `herramientas/package-lock.json`: versión y suma de cada paquete, con `npm ci` |
| El ayudante que Appium instala en el iPhone | SHA-256 en `preparar-mac.sh` |
| El Android y su emulador | `sdkmanager` compara la suma que publica Google, pero **siempre baja la última revisión**: cuál fue queda en `preparar/versiones-de-android.txt` |
| PostgreSQL, ffmpeg y la bocina virtual | Lo que traigan Homebrew y Ubuntu ese día, con las sumas de cada uno |
| macOS, Xcode y los iPhone simulados | Los de la imagen de GitHub. La versión sale en «Qué trae la máquina» |

Al subir Appium: se cambia `herramientas/package.json`, se rehace el candado con `npm install --package-lock-only` y, si cambió el ayudante, `WDA_VERSION` y `WDA_SUMA`. El guion se detiene si no coinciden.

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
| `oido.mjs` | Cuándo sonó el teléfono, en una bocina virtual. Qué notas trae el aviso lo pregunta a la app (`frontend/scripts/campana.mjs`): si cambia el sonido, aquí no se toca nada |
| `rastro.mjs` | Qué le llegó a la página en cada toque |
| `unirme.mjs` | Cuántas veces cuenta el toque en «Unirme a la mesa» |
| `cancela.mjs` | Por qué el navegador cancela un toque: cuatro páginas que cambian una sola cosa, alternadas en el mismo iPhone, sin que Appium entre a la página |
| `audio-chrome.mjs` | Lo que Chrome dice de su audio: tonos pedidos, estado y reloj, para saber de quién es un silencio |
| `qr.mjs` | El QR que se le pone enfrente a la cámara |
| `sistema.mjs` | Del registro de Android: instalaciones, qué procesos murieron y por qué, y memoria. Lo dejan cámara y avisos en `registro-sistema.txt`, también en verde. En avisos, `main` y `system` sólo desde la última ronda: el guion los vacía |
| `roto.mjs` | Carta rota a propósito, para los controles |
| `ensayo.mjs` | El Chromium que hace de teléfono en un ensayo. `hoja.mjs` también vale ahí: desliza con un dedo de verdad |
| `nota.mjs`, `teclado.mjs`, `mesero.mjs` (con `mesero-avisa.mjs`), `mesa.mjs`, `cambio.mjs`, `panel.mjs`, `pegado.mjs`, `recarga.mjs`, `flecha.mjs` | Los guiones que corren en los dos teléfonos |
| `hoja.mjs`, `iphone-personal.mjs`, `iphone-avisos.mjs`, `android-avisos.mjs`, `android-camara.mjs` | Los que son de uno solo |
| `red.mjs` | Qué pasa con una petición en camino cuando cambia la red. Es una medición: llega a Carta por la red del emulador y no por `adb reverse` |
| `red-reglas.mjs`, `red-informe.mjs` | Cuándo una vuelta de `red.mjs` no vale, y las tablas de su informe |
| `tsconfig.json`, `navegador.d.ts` | La CI mira con `tsc` que ningún guion use un nombre sin definir: estos no corren en ella |
| `limpiar.mjs` | Quita lo que tenga forma de llave antes de publicar |
| `herramientas/` | Appium y lo suyo, con versión y suma |
| `resultados.mjs` | Lee lo que comprobó un guion y dice si un control cayó por lo que se rompió |
| `juntar.mjs` | Junta lo que midieron las corridas en las tablas del informe |

`PASOS` corre sólo una parte de `mesero.mjs`, `nota.mjs`, `hoja.mjs` y `android-avisos.mjs`; `VUELTAS`, cuántas veces repite cada comprobación.

**Para probar el código de otra rama con estos guiones,** un trabajo con `rama` en `matriz.mjs` (una rama o un SHA) y `aparte: '1'`. Así se comprueba un arreglo en el teléfono antes de fusionarlo, y el código de justo antes sirve de control:

```js
'ios-nota-arreglada': { que: 'la nota, con el arreglo', aparte: '1', guion: 'nota', rama: '<SHA de la rama>', ...IOS_26 },
'ios-nota-antes': { que: 'control: la nota, antes del arreglo', aparte: '1', guion: 'nota', rama: '<SHA de antes>', cae: '<la comprobación que debe caer>', ...IOS_26 },
```

**`rama` vale en los dos sistemas desde T-4.139**; antes Android la ignoraba sin avisar (T-4.111). Antes de probar nada, el paso «Qué código se prueba» (`producto.mjs`) escribe «Producto: <SHA>» y falla si eso no es la `rama` pedida o si el build es de otro commit. `red.mjs` además sabe `rama=<SHA entero>` en `pasos`, que construye sólo el frontend de ese commit.

**Para comprobar con `red.mjs` un arreglo del frontend** (el de la red callada, por ejemplo), en una rama `agente/telefonos-…` que parta de `master` y no toque el frontend: estos cuatro trabajos en `matriz.mjs`, con el SHA de 40 letras ya empujado, y `Teléfonos: android-red-arreglo, android-red-arreglo-base, android-red-arreglo-copia, android-red-arreglo-copia-base` como última línea del commit. Cada arreglo va con su igual sobre `master` **en la misma corrida**: sin eso, una máquina distinta puede pasar por arreglo.

```js
'android-red-arreglo': { que: 'el arreglo, con el reintento en camino', aparte: '1', guion: 'red', pasos: 'persona,rama=<SHA>,callada-5', minutos: 75 },
'android-red-arreglo-base': { que: 'control: master, con el reintento en camino', aparte: '1', guion: 'red', pasos: 'persona,callada-5', minutos: 75 },
'android-red-arreglo-copia': { que: 'el arreglo, con la copia a la vista', aparte: '1', guion: 'red', pasos: 'con-copia,rama=<SHA>,callada-5,callada-20', minutos: 75 },
'android-red-arreglo-copia-base': { que: 'control: master, con la copia a la vista', aparte: '1', guion: 'red', pasos: 'con-copia,callada-5,callada-20', minutos: 75 },
```

Antes de gastar una máquina, el ensayo local (Chromium de escritorio: prueba el guion, no el teléfono; en él una vuelta descartada ya es un fallo): `ENSAYO=1 VUELTAS=1 PASOS=persona,rama=<SHA>,callada-5 node pruebas/telefonos/red.mjs`. Con qué comparar: las corridas de `docs/plan/perf/2026-12-26-red-en-el-telefono.md`.

**Arreglado se ve así**, y siempre contra su igual sobre `master`: con el reintento en camino, el menú se ve antes **y llega del servidor, no de la copia** (columna «El menú que se vio llegó de»; hoy, con la red callada, es la copia); con la copia a la vista, al servidor llegan peticiones además de la retenida. **El informe de la red no se rehace con `juntar.mjs` sino con `red-informe.mjs`** (mismos argumentos), que saca los trabajos `android-red-arreglo*` en su propia sección.

Se quitan de `matriz.mjs` cuando el arreglo entra a `master`: desde ahí lo comprueba el trabajo de siempre. **Antes de quitarlos se suma su corrida al informe:** `juntar.mjs`, como `red-informe.mjs`, reconoce un trabajo por la matriz, y a uno que ya no está se lo salta sin decir nada.

Las tablas del informe de las demás vueltas (no el de la red) se rehacen con `node pruebas/telefonos/juntar.mjs <carpeta de artefactos> <informe.md> <id de corrida>…`; sin corridas (`juntar.mjs - <informe.md>`), con los datos que ya están en su `.json`.

## Reglas para un guion nuevo

- **Se toca el vidrio.** Los toques son gestos del sistema en un punto de la pantalla y el texto sale de las teclas. La página sólo se lee: un `click()` desde JavaScript no mueve el foco ni abre el teclado, que es justo lo que se quiere saber.
- **Sin su condición previa, una comprobación no dice nada** (`medida()` de `resultados.mjs`): si ningún toque llegó en su tramo, la página no creció o no había teclado, sale «no se midió», el trabajo queda en rojo y un control así no cuenta. Antes, un control pasaba en verde con «ningún toque llegó» (T-4.139).
- **Cada comprobación lleva su control**: el mismo guion con Carta rota (`roto: '1'` en `matriz.mjs`), y `cae` dice qué comprobación tiene que salir en rojo. Un rojo cualquiera no cuenta: el guion pudo caer antes de llegar a lo roto.
- **Un control cambia un texto del build, y una tarea que reescriba ese código lo deja sin romper nada** (T-4.142 movió la guarda de «Mi orden», hoy «Mi mesa»). Sale «El control no cuenta», nunca verde; antes de una vuelta se puede comprobar sin teléfono llamando a `distRoto` (`roto.mjs`) sobre un build (T-4.139).
- **La red lenta se hace a propósito**: `frente.retener` deja en camino las peticiones que se le digan hasta soltarlas. La página se rinde a los 15 s, y teclear en el simulador tarda un segundo por letra: `deCorrido` aprende antes dónde está cada tecla y tarda la mitad. Un toque por pedido: con varias teclas en un solo gesto, el iPhone repetía unas y se comía otras.
- **Los tiempos los anota la página** (`vigia.mjs`). Preguntar desde fuera mide lo que tarda la pregunta.
- **Para saber qué mueve una pantalla, anótalo desde la página antes de creer una causa leída** (T-4.124): `scroll` (en captura), `focusin`, `resize` de `visualViewport` y un `MutationObserver`, puestos con `mirar` y leídos al acabar. La causa que se sospechaba (el desplazamiento al enfocar el campo) no era: era el dedo de la persona. **En Safari, lo que `mirar` parchea en un prototipo no vio las llamadas de la página** (en el ensayo con Chromium sí): escucha sucesos, no envuelvas funciones.
- **Cada toque deja su rastro** (`rastro.mjs`): si a la página no le llegó su `click`, o si el paso falla, el registro dice qué sucesos llegaron, qué había bajo el dedo, dónde estaba el botón y si la pantalla se estaba moviendo. Sin ningún suceso, el toque no le llegó a Carta.
- **Un toque puede perderse** en una máquina lenta. Si lo que se quiere saber es otra cosa, `tocarHasta` lo repite y cuenta los que no contaron; si se quiere saber del toque, se toca una vez.
- **Un toque recién cargada la página puede no llegarle** (T-4.139): un segundo después de recargar, Chrome de Android todavía acomodaba la ventana y el toque no dejó ni un suceso. Tras cargar se espera, o se usa `tocarHasta`.
- **Para un toque que tiene que caer pegado a algo** (T-4.139, `pegado.mjs`): el punto se mide antes con `puntoDe` y se toca con `tocarEnPunto`, sin buscar nada; lo que llega se retiene y se suelta con el dedo ya en camino, y la página anota cuándo apareció y cuándo llegó el clic. Sólo cuentan los toques que cayeron en su tramo; los demás se repiten.
- **Lo que el teléfono guarda en su caché no vuelve a tardar**: `GET /p/textos` se guarda cinco minutos, así que la segunda mesa ya lo tenía. `frente.estado.sinCache` lo sirve sin guardar.
- **En un iPhone alto, una hoja que crece sube y su botón no se mueve**: romper que se vuelva a medir el teclado no tira nada. Ese control va en un iPhone chico (`iPhone SE (3rd generation)`, con iOS 18).
- **Un salto al deslizar se mide en lo que había en pantalla** (la hoja de texto a dos quintos, cuadro por cuadro), no en un bloque fijo, y un botón se sigue por su nodo: lo que llega puede traer otro con el mismo texto. El arrastre que hace una pausa antes de levantar el dedo no deja inercia.
- **Si la inercia se corta, o la lista salta, se ve en dónde acaba** (T-4.139): el mismo deslizamiento, sin que llegue nada y con pedidos, y se comparan las medianas de lo que subió lo leído. La velocidad cuadro por cuadro no sirve: el Android simulado deja de pintar hasta 0.9 s al llegar un pedido. Con sitio de sobra debajo, para que el fondo no la pare; si sin pedidos ya varía más que media comanda (iOS 18 simulado), no se puede medir y la comprobación lo dice.
- **En el iPhone, abrir una dirección por fuera deja dos pestañas y `mirar` puede leer la de antes** (T-4.139): lo que tenga que pasar en una pestaña nueva va al final del guion y se mira con los ojos del sistema (`hay({ texto })`).
- **Dónde acaba no basta para saber si la inercia se cortó** (T-4.139): si el pedido entra tarde queda poco por recorrer y el corte cabe en el margen. Se compara lo que la lista siguió desde que entró algo con lo que le faltaba, a esa misma altura, al deslizamiento sin pedidos.
- **Límite conocido en iPhone** (T-4.128, decidido el 30 de diciembre de 2026): la compensación con `scrollBy` corta la inercia y no hace nada con el dedo puesto. `mesero-avisa.mjs` lo mide y no lo juzga en iPhone (`sinJuzgar`), con las cifras de referencia al lado; en Android sí se juzga. Si se arregla, vuelven a ser comprobaciones.
- **La orden de deslizar no vuelve hasta que la lista para** (T-4.139): lo que tiene que llegar con la lista en movimiento lo suelta la propia página al levantarse el dedo (`touchend` pide una ruta de `frente.paginas`). Y la llegada se mira en el alto de la página, sin restar la ventana, que cambia cuando la barra del navegador se esconde. El ensayo no tiene inercia.
- **«Mi mesa» y «Mi cuenta» son páginas, no hojas** (T-4.147): están en `main[data-pagina]`, se cierran con la flecha (`AL_MENU`, `A_MI_MESA`) o con `telefono.atras()`, y recién abiertas no atienden ningún toque durante 600 ms (`abrirMiMesa` ya lo espera). El botón de abajo es fijo y tapa lo que se desliza: antes de tocar otro botón de la página, `traerALaVista`.
- **Quien está en una mesa ve «Estás en la mesa N» o el menú con la campana** (`CAMPANA`; T-4.139): una comprobación que mire sólo la campana da por fuera a quien está en su bienvenida. Mira la captura antes de creer un rojo.
- **Varios ensayos a la vez** (`ENSAYO=1`): cada uno con su `PUERTO_FRENTE` y su `CARTA_SALIDA`; sin eso chocan en el puerto 8443 (T-4.147). Los que entran al panel del dueño necesitan un build con las cuatro `VITE_FIREBASE_*` falsas de `telefonos.yml`, en `CARTA_DIST`: sin ellas dicen «No apareció en la página: Tu correo».
- **El Chromium sin cabeza da los avisos por bloqueados**: el ensayo de la tarjeta le dice que aún no se le preguntó.
- **iOS 26 va en la máquina de macOS 15** (`IOS_26` en `matriz.mjs`): en la de macOS 26 el mismo iPhone tarda casi el doble.
- **Un rojo puede ser de la máquina.** El Mac de GitHub tiene tres núcleos y el simulador lo llena: `maquina.log` dice cada 12 s quién se lo come. Un control que tarda más de 25 s en responder lo dice en el registro. Antes de culpar a Carta, mira la captura y ese archivo. Con carga de cien o más se han visto toques perdidos, capturas que vencen y un minuto sin nada anotado (T-4.139); la mesa dice en cada comanda la carga y lo que tardó el servidor.
- **El ícono de un iPhone se lee en lo que iOS guardó** (`telefono.accesos()`: nombre, dirección y si abre sin la barra), no en la página: Safari toma el manifiesto del HTML que llegó y no vuelve a mirar el que la app cambia, y Chromium y Android sí, así que en ellos salía en verde (T-4.139). El ícono abre por el nombre guardado, nunca por uno escrito en el guion.
- **Con la app de un ícono abierta de fondo, `mirar` puede leer su ventana y no la de Safari** (T-4.139): lo que se anote de una página lleva su `location.pathname`, y para saber que Safari ya la enseña se busca en el árbol (`buscar`).
- **Carta ignora el toque en lo que se acaba de mover** (T-4.128): antes de tocar un botón que pudo correrlo un aviso, `quietoUnRato`. El rastro (`empujes`) dice si había un aviso y a qué hora se fue.
- **El informe enseña la última corrida de cada trabajo, salga como salga, y las de antes** (`juntar.mjs`). Las cifras que se citan salen de los artefactos con las cuentas de `medidas.mjs`, nunca copiadas del registro: vencen a los 14 días y las escritas a mano no se pudieron repetir (T-4.139).
- **No hay lista de fallos conocidos** (T-4.139): una escondía en verde el ícono que no abría la app del personal. Lo que está roto en Carta sale en rojo y lleva su tarea.
- **Lo que se comprueba es lo que se ve o lo que quedó en la base**, nunca que el toque «haya salido».
- **Donde Play Store se queda encendida (cámara y avisos), unos minutos después de encender actualiza los servicios de Google**, y el Chrome que ya los usa se reinicia solo («forcing restart») a media prueba. `encender-android.sh` espera a que acabe antes de abrirlo, sin apagar nada (T-4.111). Se vio en el registro del sistema; en las dos primeras caídas de la cámara la actualización coincide, pero su registro no llega a la línea del cierre.
- **En `android-avisos`, la ronda `sin-limite` espera cada aviso 240 s**, lo que Google guarda uno de Carta; las demás, un minuto. Con un minuto, en sueño profundo el aviso siguiente sustituía en la cola de Google al que aún no salía (misma cabecera `Topic`). En 2 corridas con 240 s (27-dic-2026) ninguno pasó de 180 s ni se perdió: en una, el teléfono recibía cada 180 s y tardaron 39 s uno y 179 s cuatro; en la otra los cinco llegaron en 0.4 s, así que ésa no pone a prueba la explicación.
- **Sin resolver, en `android-avisos`** (una vez cada cosa, 27-dic-2026): Google contestó 410 a una suscripción ya activada y la corrida no midió nada (al activar pasa más y se reintenta); en sueño ligero llegó 1 de 5 estando dormido, y esa comprobación salió roja; y el guion avisó que los servicios de Google cambiaron a media prueba sin que los eventos muestren un cierre por instalación.
- **Nada de staging.** Sin secretos en el flujo y sin direcciones de verdad.
