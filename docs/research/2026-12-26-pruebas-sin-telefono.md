# Las pruebas con teléfono, sin un teléfono en la mano

Tarea T-4.100, 26 de diciembre de 2026. Calvin preguntó si lo que hoy pide su teléfono puede hacerse solo. Aquí está lo que se probó, con su corrida y sus capturas, y lo que le queda a él.

> **Borrador.** Faltan las corridas del iPhone y las tablas de la §3. Lo que falta dice «Pendiente».

## 1. La respuesta

**Casi todo, sí, y gratis.** GitHub presta máquinas en las que caben un iPhone simulado con Safari y un Android simulado con Chrome, los dos de verdad por dentro. Ahí corrió Carta con su menú de prueba, tocando la pantalla como una persona.

*(Pendiente: las corridas del iPhone siguen en GitHub.)*

**Lo que ninguna máquina de éstas puede:** recibir un aviso en un iPhone, saber si se oye en el ruido del restaurante, el interruptor de silencio, y juzgar si algo se siente bien.

## 2. Lo que encontró

### Un aviso al Android dormido no llega hasta que alguien toca el teléfono

Con el teléfono recién bloqueado o con Chrome cerrado, el aviso llega en segundos. Dormido, no llega: 0 de 5 en el sueño ligero y 0 de 5 en el profundo. Sale en 2 o 3 segundos **cuando se enciende la pantalla**.

**Cuándo se duerme.** El sueño ligero empieza con la pantalla apagada y sin cargador, aunque el teléfono se mueva: también en la bolsa. El profundo pide además que esté quieto ([Google](https://source.android.com/docs/core/power/platform_mgmt)). En el ligero, Android abre una ventana cada tantos minutos y ahí salen los avisos que esperaban.

*(Pendiente: se está midiendo cuánto espera cada aviso con el teléfono solo 42 minutos.)*

**Por qué.** Google entrega el aviso, pero Chrome lo mete en una tarea de Android que espera a que el teléfono despierte. El propio Android lo dijo en la corrida: la tarea lo tenía todo listo menos `readyNotDozing`. Está en el código de Chrome, igual en la versión que se probó (133) y en la de hoy: «Delivery might get delayed by Android if the device is currently in doze mode» ([`ChromeGcmListenerServiceImpl.java`](https://chromium.googlesource.com/chromium/src/+/main/chrome/android/java/src/org/chromium/chrome/browser/services/gcm/ChromeGcmListenerServiceImpl.java)). Mandarlo como urgente, que es lo que ya hace Carta, no lo evita.

**A qué afecta:**

- **Al paso P22,** que pide que suene «en menos de 4 minutos» tras 30 minutos quieto.
- **A T-4.61,** que cuenta con estos avisos para la comanda sin atender.

**Tiene arreglo, y lo pone el dueño del teléfono.** Con Chrome en «Sin restricciones» de batería, el aviso llegó 5 de 5 veces en menos de medio segundo con el Android en sueño profundo. El ajuste está en **Ajustes → Aplicaciones → Chrome → Batería** ([Google](https://developer.android.com/topic/performance/background-optimization)); cada marca lo nombra a su manera. Gasta algo más de batería. Carta no puede cambiarlo sola: tendría que pedirlo al activar los avisos.

### En iOS 26, el teclado tapa las seis cifras

Al tocar «Unirme a la mesa» sale solo el teclado de números. Con la barra que Safari le pone encima, tapa casi por completo las seis casillas y del todo el botón «Entrar a la mesa». Se puede seguir: se escriben las cifras y se toca la palomita para bajar el teclado. Pero nadie ve lo que escribe. *(Pendiente: si pasa igual en iOS 18.)*

### El iPhone simulado no recibe avisos, y no es por Carta

El iPhone pide su dirección de avisos y Apple se la niega. Su registro lo dice: «Could not get certificate from simulator […] "Client is not supported."». Apple sólo da esos avisos a un simulador que corre en una Mac de verdad ([Xcode 14](https://developer.apple.com/documentation/xcode-release-notes/xcode-14-release-notes)), y las de GitHub son virtuales. **Recibir un aviso en un iPhone sólo se prueba con uno de verdad.**

### La primera vez, el lector de QR del Android tarda

Chrome usa un lector que Google baja a cada teléfono cuando lo necesita. En el teléfono recién estrenado tardó cerca de dos minutos en estar. Después lee en menos de dos segundos. Mientras tanto se puede escribir el código.

## 3. Qué corre solo

El flujo «Teléfonos simulados» ([`.github/workflows/telefonos.yml`](../../.github/workflows/telefonos.yml)) corre con un push a la rama de la tarea, o a mano. Levanta Carta dentro de la misma máquina, con la semilla. Nunca toca staging, no lee ningún secreto y todo lo que sale en sus registros es de mentira. Cómo se usa: [`pruebas/telefonos/LEEME.md`](../../pruebas/telefonos/LEEME.md).

Las tablas de esta sección las escribe [`juntar.mjs`](../../pruebas/telefonos/juntar.mjs) desde los resultados de cada corrida; los datos están en [el `.json` de al lado](2026-12-26-pruebas-sin-telefono.json). Cada nombre lleva a su corrida. Las capturas se borran a los 14 días.

### Lo que comprobó

<!-- tabla:medido -->
<!-- /tabla:medido -->

### Los controles

El mismo guion, con Carta rota a propósito. Si no sale en rojo, la prueba no vigila nada.

<!-- tabla:controles -->
<!-- /tabla:controles -->

### Cuánto tarda y cuánto cuesta

<!-- tabla:minutos -->
<!-- /tabla:minutos -->

- **Hoy no cuesta nada.** En un repositorio público, estas máquinas son «free and unlimited» ([GitHub, máquinas](https://docs.github.com/en/actions/reference/runners/github-hosted-runners)), con cinco Macs a la vez como máximo ([límites](https://docs.github.com/en/actions/reference/limits)).
- **Cuando el repositorio pase a privado (B12), sí.** La Mac cuesta 0.062 dólares por minuto y Linux, 0.006 ([precios](https://docs.github.com/en/billing/reference/actions-runner-pricing)). El plan gratis trae 12 dólares al mes y el Pro, 18 ([qué incluye](https://docs.github.com/en/billing/concepts/product-billing/github-actions)). *(Pendiente: el total, cuando estén todas las corridas.)*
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
| B · La nota para la cocina en el iPhone | Máquina | *(Pendiente.)* | P: `ios-nota` |
| B · El aparato suena en 1 s | En parte: se graba lo que sale por la bocina | Si se oye con ruido, y en un iPhone | P: `android-mesero` |
| B · Atender, Servida, segunda ronda | Máquina | Nada | P: `android-mesa` |
| B · Bloqueado 5 min y al día en 3 s | En parte: Android con número y 5 min reales | El iPhone, que con poca memoria puede tirar la página | P: `android-mesero`; S |
| B · Lo que dice la tarjeta de la mesa en cada momento | Máquina | Nada | P: `android-mesa` |
| B · Las tres cuentas, los pagos y liberar | Máquina | Nada | P: `android-mesa` |
| C · Cambiarse de mesa, y que no deje si ya pediste | Máquina | Nada | P: `android-cambio` |
| D · El ícono del personal en el iPhone | Máquina | *(Pendiente.)* | P: `ios-personal` |
| D · Baja con la sesión abierta, y «Usar este teléfono» | Máquina | Nada | P: `ios-personal` |
| E · Mesa sin movimiento: suena una vez, «Todo bien», bloqueado no suena | Máquina, en Android | Que Safari deje sonar | P: `android-quieta` |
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
| C · Que llegue tras 30 min quieto | Máquina: **no llega hasta que despierta** (§2) | Confirmarlo una vez, si quieres | P: `android-avisos`; D |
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

**Los teléfonos simulados hacen el trabajo largo. Tú haces 40 minutos, solo, con tu iPhone y tu computadora.**

- **Qué corre solo:** una mesa completa con dos Android a la vez, la nota para la cocina, cambiarse de mesa, el teléfono del mesero con su sonido, el bloqueo, el wifi que se queda sin internet, la mesa sin movimiento, el panel y los avisos en Android. En el iPhone, lo que dice la §3.
- **Cada cuándo:** antes de cada versión, junto a la noche de La Ceiba, y cuando una tarea toque algo que sólo se ve en un teléfono. *(Pendiente: cuánto tarda una vuelta.)* Nadie tiene que mirarlo: si algo sale en rojo, la sesión lo lee y lo corrige.
- **Qué te queda:**

| Paso | Antes | Ahora | Con qué |
|---|---|---|---|
| P11 · El panel | 20 min | 5 min | Tu iPhone |
| P1 · Los teléfonos | 2 h 15 min, cuatro aparatos y dos personas | 15 min, tú solo | Tu iPhone y tu computadora |
| P22 · Los avisos | 30 min, y media hora con el Android quieto | 20 min | Tu iPhone y tu computadora |
| P10 · El complemento | 45 min | Nada | — |
| **Total** | **3 h 50 min, y media hora de espera** | **40 min** | |

Los minutos de «Ahora» son mi estimación, no una medida.

- **No hace falta pagar nada.** Rentar un iPhone real no resuelve lo que falta: ninguna empresa dice que un aviso web llegue a los suyos (§5).

## 8. Los pasos, reescritos

### P11 · Entrar a tu panel desde tu iPhone (5 min, tu iPhone)

Lo demás ya lo comprobó un iPhone simulado. Falta Google, porque usa tu cuenta.

1. En el iPhone abre [staging.carta.cooking/admin](https://staging.carta.cooking/admin). Debe llevarte a panel-staging.carta.cooking.
2. Entra con Google. Si dice «The requested action is invalid», avísame y sigue.
3. **Salir**. Entra otra vez, ahora con el enlace que llega a tu correo.
4. Escribe «entré con los dos», o lo que viste.

### P1 · Lo que sólo tu iPhone sabe (15 min, tu iPhone y tu computadora)

Una máquina ya sentó a la mesa, pidió, cobró y liberó. Aquí va lo que ella no puede: tu cámara, tu bocina y tu bolsillo.

1. En la computadora abre [panel-staging.carta.cooking/admin](https://panel-staging.carta.cooking/admin) → **Mesas** → **Descargar QR (PDF)** y déjalo en pantalla. En otra pestaña, abre **Pedidos**.
2. Lee el QR de una mesa con la cámara del iPhone: debe abrir el menú. En **Pedidos** abre esa mesa → **Dar entrada**, y escribe las seis cifras en el iPhone.
3. Agrega un platillo, escribe «sin cebolla» en «Nota para la cocina» y toca **Confirmar mi orden** sin cerrar el teclado. La nota debe verse en **Pedidos**.
4. Ahora el iPhone va a ser el del mesero. Ábrele el panel → **Personal** → **Usar este teléfono** → **Sí, usarlo**, y entra con tu PIN. Toca la pantalla una vez: Safari no deja sonar antes.
5. En la computadora: **Mesas** → la última mesa → **Regenerar código**. Sale su dirección nueva: ábrela en una ventana privada. Dale entrada desde el iPhone, pide algo y confirma. El iPhone debe sonar. Apunta si lo oirías en un restaurante lleno.
6. Pon el interruptor de silencio, pide otra cosa y apunta si suena.
7. Bloquea el iPhone 5 minutos, pide algo más desde la computadora y desbloquéalo: en 3 segundos debe estar al día.
8. Escríbeme lo que apuntaste y qué iPhone es.

### P22 · Que tu iPhone suene con la app cerrada (20 min, tu iPhone y tu computadora)

Igual que hoy en las partes A y B. **Se quita la parte C, la del Android:** ya se probó con los avisos de Google de verdad. Y su prueba de los 30 minutos quieto no iba a pasar (§2).

### P10 · Se retira

Lo sustituye la §6. Si se quiere la idea, es una tarea nuestra.

## 9. Lo que hay que decidir

1. **¿Publicamos v0.3.0 con las pruebas simuladas y tus 40 minutos, sin juntar cuatro aparatos?** Lo recomiendo. Lo que se pierde es ver a tres personas de verdad usarla a la vez, y eso se ve mejor en el primer restaurante.
2. **¿Retiramos el complemento de D14?** Lo recomiendo (§6).
3. **¿Qué hacemos con el Android quieto?** Recomiendo que Carta lo pida al activar los avisos en un Android, con el paso para poner Chrome en «Sin restricciones», y que lo diga claro si no se hace. Es una tarea chica y va antes de T-4.61. La alternativa es no hacer nada y contar con que alguien prenda la pantalla.

## 10. Hasta dónde llega esto

- **Un simulador no es un teléfono.** Usa la memoria y el procesador de la máquina. Lo que dependa de un iPhone viejo o lleno de apps no se ve aquí.
- **El iPhone simulado va lento.** Los tiempos medidos en él son un techo, no lo que vería una persona.
- **El corte de internet es de la red de la prueba**, no de un módem.
- **Los datos se pierden a los 14 días.** Lo que importa está en este informe y en su `.json`.
- **El flujo todavía no está en `master`.** Hasta entonces sólo corre con un push a su rama.

## 11. Fuentes

Leídas el 26 de diciembre de 2026.

- GitHub: [máquinas](https://docs.github.com/en/actions/reference/runners/github-hosted-runners), [límites](https://docs.github.com/en/actions/reference/limits), [precios](https://docs.github.com/en/billing/reference/actions-runner-pricing), [qué incluye cada plan](https://docs.github.com/en/billing/concepts/product-billing/github-actions).
- Apple: [qué no hace el simulador](https://help.apple.com/simulator/mac/current/en.lproj/devb0244142d.html), [avisos en el simulador desde Xcode 14](https://developer.apple.com/documentation/xcode-release-notes/xcode-14-release-notes).
- Google: [cuándo se duerme un Android](https://source.android.com/docs/core/power/platform_mgmt), [qué detiene mientras duerme](https://developer.android.com/training/monitoring-device-state/doze-standby), [la cámara del emulador](https://developer.android.com/studio/run/emulator-use-camera), [el lector de códigos de Chrome](https://developer.chrome.com/docs/capabilities/shape-detection).
- El código de Chrome: [cómo entrega un aviso](https://chromium.googlesource.com/chromium/src/+/main/chrome/android/java/src/org/chromium/chrome/browser/services/gcm/ChromeGcmListenerServiceImpl.java).
- WebKit: [Safari de iOS sin lector de códigos](https://bugs.webkit.org/show_bug.cgi?id=281848), [avisos aceptados que no llegan en iOS 18.7](https://bugs.webkit.org/show_bug.cgi?id=319865).
- Las de cada granja y las del complemento, junto a cada dato (§5 y §6).
