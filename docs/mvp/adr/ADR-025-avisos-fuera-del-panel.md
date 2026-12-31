# ADR-025 — Carta avisa al dueño fuera del panel: notificación en su teléfono hasta que la confirme, y correo a un buzón comprobado

**Estado:** aceptada (Calvin, 2026-12-23, al contestar B25: «Todo, antes del piloto»; se construye con T-4.58 a T-4.61); **enmendada el 2026-12-25 con B31: primero al personal, y el correo apagado (§10)**; **enmendada el 2026-12-31 con B72: al personal, también en el momento (§11)** · **Fecha:** 2026-12-23 · **Enmienda:** [ADR-018](ADR-018-entrega-por-eventos.md) (punto 7), [ADR-023](ADR-023-panel-en-su-subdominio.md) §4, [02 §6 y sus dos tablas](../../plan/02_Arquitectura_v1.md), `CLAUDE.md` y un escenario de la Spec 005 · **No cambia:** ADR-012, ADR-016 ni ADR-019; la línea de eventos sigue igual · **Especificación:** [Spec 007](../../specs/007-avisos-al-dueno/spec.md) (US-45) · **Decisiones:** B17, B21, B22 y B31 del registro

> De dónde sale cada cifra: **[medido]** es de los guiones locales del 23 de diciembre de 2026 (spec, §11); **[fuente]** es documentación oficial leída ese día, con su enlace en la spec, §12; **[supuesto]** es juicio y su dato por conseguir está en la spec, §10.

## Lo que choca con lo ya escrito

1. **«Sin push».** Lo dicen el ADR-018, 02 §6 y `CLAUDE.md`. Cambia sólo para el dueño (§1).
2. **«El panel no registra *service worker*».** Lo dice el ADR-023 y T-4.40 está por construirlo. Sin uno no hay notificaciones en Chrome. Vuelve uno que sólo recibe avisos (§2).
3. **B21 dice «correo de respaldo para quien no tenga notificación».** No basta: que Google o Apple acepten un aviso no quiere decir que llegó [fuente: RFC 8030]. El correo cubre también a quien la tiene y no la recibió (§5).
4. **La Spec 006 manda el correo de baja también al correo del restaurante** (T-4.47), que hoy nadie ha comprobado. Al entrar T-4.58, va ahí sólo si está comprobado.

## Contexto

T-4.29 le escribe al dueño cuando una comanda lleva más de 10 minutos sin atender (G1). Calvin contestó que en tiempo real prefiere una notificación (B21), y que no se escriba a un buzón sin comprobar (B22). El panel ya avisa por eventos, pero sólo con la página a la vista.

Esto es para uno a tres restaurantes de piloto. Donde una regla sólo servía para sostener a otra, se quitaron las dos.

## Decisión

### 1. La notificación es otra vía; la línea de eventos no se sustituye

La línea pone al día una pantalla abierta. La notificación llama a quien no la está viendo.

| Documento | Hoy dice | Dirá |
|---|---|---|
| ADR-018, punto 7 | «Con el teléfono bloqueado o la app en segundo plano no llega nada, y está bien» | «…no llega nada **por la línea**, y está bien. Al dueño le llega además una notificación por las comandas sin atender (ADR-025)» |
| `CLAUDE.md`, Arquitectura | «Sin WebSockets ni push.» | «Sin WebSockets. Push sólo para avisar al dueño (ADR-025).» |
| `CLAUDE.md`, T-3.7 | `GET /admin/eventos/{rid}`, «la única ruta de `/admin` sin token» | «una de las rutas de `/admin` sin token, con las del ADR-025» |
| 02 §6, punto 5 | «Sin push en la v1.» | «El push sólo avisa al dueño de comandas sin atender (ADR-025).» |
| 02, fila «Notificaciones» | «Ninguna *push*: la línea de avisos cubre al comensal y al personal con la app en primer plano» | «Al dueño, push y correo (ADR-025). Al comensal y al personal, sólo la línea, con la app en primer plano» |
| ADR-023, §4 | «Dos entradas en el build, y el panel sin *service worker*»; «al arrancar quita el que encuentre con sus cachés» | «Tres entradas en el build» (la de avisos, §2); «el panel registra sólo el de avisos, y al arrancar quita **cualquier otro**, con sus cachés» |
| Spec 005, escenario de AC-43.14 | «no queda nada instalado en el panel» | «no queda nada **de esa versión** en el panel» |

**Se quedan como están** (lo del mesero dejó de quedarse el 25 de diciembre: §10)**:** «nada con la página oculta» (habla de la línea), la Spec 005 §11 («Instalar el panel como app» sigue fuera: lo que se instala es la página de avisos) y su §6.5 («Carta nunca te va a pedir… que nos mandes o pegues un enlace»).

### 2. La pieza mínima en `panel.carta.cooking`

**Una carpeta, `/admin/avisos/`, con tres archivos:** una página, un worker y un manifiesto.

- **El worker** escucha dos cosas: llegó un aviso y alguien lo tocó. No escucha `fetch` ni usa cachés. Sólo anota en el teléfono el último aviso de comandas, y el que se toca, para que la página lo enseñe.
- **La página** es para el iPhone. Ahí se instala, se conecta y se ve el último aviso. **No tiene sesión ni carga Firebase.** Es una entrada propia del build (`avisos.html`).
- **El manifiesto** se llama «Carta Avisos», abre esa página y sólo lo enlaza ella. El panel sigue sin manifiesto, como lo construye T-4.40.

El worker manda sólo en esa carpeta. Lo que la Spec 005 ganó se conserva:

| Lo ganado | Por qué sigue |
|---|---|
| Nada viejo guardado | El worker no contesta páginas. El panel queda fuera de su alcance, y la página de avisos llega de la red aunque esté dentro [medido: la versión nueva sale a la primera recarga, sin cachés] |
| Despliegue y marcha atrás inmediatos | Los tres archivos salen `no-cache`. Los avisos, al volver atrás, siguen por correo (§8) |
| Trusted Types (T-4.42) | Se añade una política, `carta-avisos`, que sólo acepta la dirección de ese worker [medido: sin ella el registro falla] |
| Reparto que niega por omisión | Los tres entran en la tabla, sólo en la dirección del panel |

**El que hoy está en `carta.cooking` no se toca.** El permiso de notificaciones es por dirección, así que a un comensal nunca se le puede pedir: una razón más para mudar el panel primero.

**La limpieza pasa a ser por alcance.** `liberarServiceWorker` quita hoy todos los que encuentra. Eso borraría también la suscripción [fuente: W3C, Push API §3.4.3]. Quitará los demás y dejará el de avisos.

### 3. Qué viaja y qué se ve

Va cifrado de punta a punta (RFC 8291). Google, Apple o Mozilla ven a qué aparato va, cuándo y cuánto pesa; no ven el texto.

> **3 comandas sin atender · La Ceiba**
> La más antigua: mesa 7, desde las 21:04.

- **Nunca lleva** alias, platillos, importes, notas ni quién atiende.
- **Cuenta todas las que siguen sin atender**, porque sustituye a la anterior, y dice la hora, no los minutos: sigue siendo cierto si se lee tarde.
- **Urgencia alta y 4 minutos de vida.** Sin urgencia, un Android quieto puede retrasarla [fuente: Google]. Con 4 minutos caduca antes de la revisión siguiente. Los avisos sobre la cuenta («Se conectó otro teléfono») nadie los repite: viven un día.
- **La etiqueta y el `Topic` son un HMAC del restaurante.** El `Topic` viaja sin cifrar. **La de prueba y los avisos sobre la cuenta llevan los suyos**: con los mismos borrarían de la pantalla, o de la cola, uno de verdad [medido].
- **En la pantalla bloqueada se lee**, salvo que la persona lo oculte en su teléfono.
- **El formato es el declarativo de Safari** (`web_push: 8030`, con `mutable: true`, título y `navigate`): desde iOS 18.4 el iPhone enseña el aviso aunque el worker falle. Los demás lo leen como un JSON cualquiera. Con ese formato Safari entrega el contenido en `event.notification` y deja `event.data` vacío [fuente: W3C]; el worker lee las dos formas.

**Al tocarlo:** en Android se abre Pedidos de ese restaurante, en la ventana que ya estaba si la hay. El worker no puede mover una ventana del panel [medido: `navigate()` da error]; le manda un mensaje y el panel se mueve. En iPhone se abre la página de avisos.

### 4. De quién es la suscripción

**De una persona en un teléfono.** En cada envío se busca quién es dueño activo (`permisos.ROLES_DUENO`) de un restaurante activo: perder el rol o dar de baja el restaurante (Spec 006) la calla sin tocar ninguna fila.

**Sólo teléfonos:** iPhone y Android que se anuncia como móvil. Una computadora o una tablet pueden ser las del local y confirmarían solas.

**En Android** se activa desde el panel, con la sesión abierta. Cuenta cuando ese teléfono confirma la de prueba.

**El iPhone se conecta con un código; no entra al panel.** La app instalada no comparte la sesión con Safari [fuente: WebKit]. En vez de volver a entrar ahí:

1. La página de avisos pide el permiso, crea la suscripción y enseña un código `XXXX-XXXX` que vence a los 10 minutos, como el de los aparatos del personal (ADR-019).
2. El dueño lo escribe en su panel, donde ya entró. El panel le pregunta si tiene ese iPhone en la mano.
3. Al iPhone le llega la de prueba, con el restaurante y un número. El dueño lo escribe en el panel. **Hasta entonces no cuenta.**

**No le da sesión ni llave del panel.** Quien engañe a un dueño para que escriba su código (RFC 8628 §5.4) lee mesas y horas y puede callar avisos; no entra a nada. Tendría que lograr también que le escriba el número. **«Se conectó otro teléfono» sale a los demás teléfonos del dueño y al correo comprobado de sus restaurantes** (uno por dirección, con los topes del §7): quien sólo tenía correo también se entera de que ahora un teléfono puede callarlo. Ajustes → Avisos enseña cuándo se conectó cada uno.

| Qué pasa | Qué hace Carta |
|---|---|
| «Salir» en Android | Quita la suscripción en el servidor y en el navegador. Con que una salga, basta |
| Entra otra cuenta en ese Android | El navegador recuerda qué cuenta activó. Si es otra, la quita sin preguntar |
| «Quitar» desde otro aparato | Le llega una última notificación, «Este teléfono ya no recibe avisos», y se borra |
| La sesión caduca | Nada: no puede callar los avisos |
| Presta o pierde el teléfono | Quien lo tenga ve los avisos, hasta «Quitar» |
| Ya hay 5 teléfonos [supuesto] | Se rechaza y se pide quitar uno |

**Al abrir el panel** en un Android que estaba activado, pregunta si sigue vivo. Sólo un «no» claro cambia la tarjeta a «Este teléfono ya no recibe avisos», con el botón para activarlo. Un error o la falta de red no tocan nada. Activar siempre crea una suscripción nueva, así que nunca hereda la de otra persona. **La página del iPhone pregunta lo mismo al abrirse,** con su propia dirección y sin sesión, y sólo ofrece **Activar** si ya no está conectado: si no, tocarlo otra vez lo desconectaría.

**La dirección la manda el navegador, y es una URL.** Sólo se admiten `https`, puerto 443, sin usuario ni contraseña, y tres destinos [fuentes: Google, Mozilla y Apple], al guardar **y** al enviar:

`fcm.googleapis.com` · `updates.push.services.mozilla.com` · `*.push.apple.com`

Sin redirecciones, sin proxy del entorno, con 5 s de plazo [supuesto]. La llave del navegador se valida como punto de la curva y su secreto mide 16 bytes. A un teléfono sin dueño no se le envía nada: pedir un código no hace que Carta llame a ningún lado.

**La dirección es un secreto** [fuente: RFC 8030 §8.3]: nunca sale en el log, en Sentry, en `/metrics` ni en una respuesta. Hoy saldría: `httpx` escribe en el log la dirección de cada petición [medido], y `app/core/registro.py` tiene que callarlo.

### 5. Notificación y correo juntos

La revisión es la de T-4.29: un solo proceso, cada 5 minutos más lo que tarde la anterior. Sólo un relevo entre procesos puede acercar dos; por eso el correo espera 4 minutos desde que se vio la comanda, lo que vive la notificación. A las 6 horas (`VENTANA_MAXIMA_HORAS`) una comanda deja de avisarse.

**Cada comanda tiene dos marcas, y son independientes:**

- **La confirmó un teléfono.** Se acaba todo para esa comanda. Mientras no pase, la notificación se repite en cada revisión.
- **Salió por correo.** Se acaba el correo para esa comanda, no la notificación.

| Los teléfonos del dueño | 21:15, la primera revisión | 21:20 | Después |
|---|---|---|---|
| **Encendido** | Suena y confirma | Nada | Nada |
| **Sin red; vuelve a las 21:27** | Sale y no llega | Correo, y otra notificación | Suena a las 21:27 y ahí acaba |
| **Apagado toda la noche** | Sale y nadie confirma | Correo, y otra notificación | Sólo notificación, cada 5 minutos, hasta que atiendan o pasen 6 horas |
| **A todos los rechaza el servicio, o pide esperar** | Correo | Otra notificación | Igual |
| **Ninguno, con correo comprobado** | Correo | Nada | Nada |
| **Encendido, sin correo comprobado** | Suena y confirma | Si no confirmó, otra notificación | Igual, sin correo |
| **Ninguno, y sin correo** | Nada | Nada | Pedidos lo dice en un aviso fijo, y Carta se entera |

**El teléfono confirma** al enseñar el aviso: el worker manda un acuse que venía cifrado dentro. Va firmado, vence a los 10 minutos y dice qué teléfono, qué restaurante y a qué hora fue la revisión: confirma las comandas de ese restaurante vistas hasta entonces, y ninguna posterior. No lleva la lista: con unas 65 comandas no cabría en los 4 KB de un aviso. Se acepta sólo si ese teléfono sigue conectado y su persona sigue siendo dueña. Quiere decir que lo enseñó, no que alguien lo leyó.

**Las marcas viven en la base** (`aviso_comanda`: cuándo se vio por primera vez, cuándo salió el correo y cuándo se confirmó). El acuse puede llegar al otro proceso, y un despliegue borraría una memoria. Que se vieron se anota **antes** de enviar, y todas, no sólo las 20 que enumera el correo. Lo demás, sólo cuando consta: si el proceso muere a la mitad, la revisión siguiente repite.

**El correo sigue como en T-4.29:** la repetición con la misma `Idempotency-Key`, sus topes de 24 y 80, su reparto y su pausa viven en la memoria del proceso. Costo, dicho: un correo repetido si el relevo cae justo entre que Resend lo acepta y se anota. **La pausa o el corte de Resend pasa a detener sólo los correos;** hoy termina la revisión entera.

**La notificación no lleva tope.** No hay cuota que repartir, y un tope se gastaría en repeticiones que nadie vio. El límite es una por revisión y restaurante: 288 al día.

| Contesta el servicio | Qué se hace |
|---|---|
| 2xx | Se espera el acuse |
| 410; y 404, salvo Apple | Se borra la suscripción. En Apple un 404 es una ruta mal armada [fuente]: error de Carta |
| Otro 4xx, o un 3xx | Correo en esa misma revisión. Se intenta otra vez en la siguiente. **No se borra**: puede ser error de Carta |
| 429 | Espera lo que diga `Retry-After`, una hora como mucho. Mientras, correo |
| 5xx o sin respuesta | Quizá salió. Sigue la revisión siguiente, como si no confirmara |

Cada teléfono responde sólo por sí mismo, y **cada servicio también**: los tres tienen su propio turno de 8 envíos a la vez, y al que deja vencer 8 plazos seguidos [supuesto] no se le llama más en esa revisión. El restaurante al que por eso, o por falta de tiempo, no se le llamó a nadie de su personal conserva su lugar en la fila, igual que los que no se alcanzaron; si sólo faltó llamarle al dueño, va en la siguiente después de ésos y antes que los que en ésta tuvieron su turno completo.

**De los 30 s de cada revisión, los últimos 10 son sólo de los dueños [supuesto].** Al personal se le empieza a llamar hasta el segundo 20 [supuesto]. Desde ahí los dueños tienen su propio turno de 8 por servicio, así que un envío al personal que siga en curso (dura 5 s como mucho) no les quita sitio: por un momento son hasta 16 a la vez, de las 20 conexiones que hay por servicio. Al dueño de un restaurante cuyo personal no alcanzó turno le suena en esa misma revisión. **Límite aceptado:** con un servicio que tarda cerca de 5 s en cada envío alcanza para los dueños de 28 restaurantes de 3 aparatos; con 40, o con 28 de 20 aparatos, algún dueño espera a la revisión siguiente (medido en 04 §11, T-4.61).

Lo que no sea un 404 ni un 410 da un evento de Sentry al cerrar los envíos de la revisión: uno por servicio y qué contestó, una vez por hora, con cuántos fueron («12 de 14 envíos») y sin decir de quién. Un servicio que no contesta es uno solo, aparte del de un plazo suelto. Si la ronda se queda sin tiempo antes del turno de un restaurante, el correo sale igual en la siguiente.

**Si no queda ninguna vía,** Pedidos enseña fijo «Nadie va a recibir avisos de este restaurante», la línea del registro de T-4.29 se conserva y a Carta le llega un evento por restaurante cada 24 horas, sólo con su id, y como mucho 10 por revisión [supuesto]: los demás, en la siguiente. Un teléfono es vía si confirmó la de prueba y su llave es la vigente, aunque su servicio lo rechace (eso ya es otro evento); un correo, si está comprobado y hay `RESEND_API_KEY`; y para Carta también un aparato del personal en turno (§10).

**Lo que dice el modelo de la regla** [medido]: 20,000 noches al azar, una dueña con dos restaurantes, 278,329 comandas, teléfonos sin red a ratos, correo caído a ratos, 3 % de buzones que rebotan, 2 % de revisiones que mueren a la mitad y 1 % de acuses perdidos. «Sin aviso» son las que siguieron sin atender al menos dos revisiones, tuvieron por dónde salir y no le llegaron:

| Regla | Sin aviso | Con los dos |
|---|---|---|
| **La propuesta** | **41** | 54,142 |
| La propuesta, sin acuses perdidos, muertes ni rebotes | 12 | 54,521 |
| Que el correo aceptado calle la notificación | 748 | 30,434 |
| Que el acuse valga para todo lo visto, también lo del otro restaurante | 5,575 | 45,808 |
| Guardar las marcas en memoria | 69 | 78,954 |
| Dar por entregado lo que el servicio aceptó | 67,508 | 493 |

**Recibir los dos es a propósito:** pasa cuando el teléfono no confirmó a la primera. Las redes del modelo son un supuesto; cuántas veces pasa se mide en el piloto. No cubre un servicio que contesta 5xx ni la falta de tiempo en la ronda: eso lo prueban las tareas.

### 6. La llave de Carta (VAPID)

- **Es un número al azar de 32 bytes**, en una variable, `AVISOS_LLAVE`. Calvin la saca con el comando de PowerShell que ya usó para `SECRET_KEY`. La parte pública se calcula de ella.
- **Una para staging y otra para producción**, selladas en Railway. Sin la variable, las notificaciones están apagadas y todo sale por correo.
- **Cambiarla apaga todas las suscripciones** [fuente: RFC 8292 §4]. Cada fila guarda la huella de la suya: las viejas no se intentan, sale el correo y el panel ofrece activar otra vez.
- **Robarla no basta para escribirle a nadie:** faltan la dirección y las llaves de cada navegador. Robar la base tampoco, sin la llave.
- **Una firma por servicio**, reutilizada 12 horas en memoria. Apple pide no renovarla más de una vez por hora y no admite más de un día [fuente]. El contacto que pide el estándar es la dirección del panel.
- **La llave efímera y la sal son nuevas en cada mensaje y teléfono.**

**El cifrado se hace a mano, con `cryptography`, `PyJWT` y `httpx`, que Carta ya trae.** Son unas 30 líneas. Dieron byte por byte el ejemplo del RFC 8291, y otra librería descifró lo que produjeron [medido].

| Alternativa | Por qué no |
|---|---|
| `pywebpush` 2.5.0 (MPL-2.0, un solo mantenedor) | Añade 10 paquetes, entre ellos otro cliente HTTP. No comprueba la dirección, no trae plazo y sigue redirecciones. `uv audit` no le encontró avisos |
| `webpush` 1.0.6 (MIT) | Sólo arma el mensaje, que es lo que hacen esas 30 líneas |
| SDK de Firebase Cloud Messaging | SDK propietario (regla dura 13), y Web Push no lo pide |

### 7. El correo comprobado (B22). Va primero y no depende de lo demás

- **Comprobado quiere decir que la huella guardada es la del correo de Ajustes.** Si el correo cambia, deja de coincidir sin que nadie tenga que acordarse.
- **El correo lo cambia, y pide comprobarlo, sólo el dueño**, como `variante_entrada`. Hoy lo cambia cualquier operador.
- **Si es el de la cuenta de un dueño activo**, se comprueba solo al abrir el panel (la revisión no tiene su token), y deja de valer si esa persona pierde el rol. El token de Firebase trae `email` y `email_verified`; se exige `true`. Ese correo no se guarda.
- **Si es otro**, sale un correo con un botón. El enlace lleva después de `#` un pase firmado con ese envío, el restaurante y la huella del correo. No llega al servidor ni a sus registros, y se borra de la barra antes de pintar la página, como el secreto de la llave de la mesa.
- **Abrir el enlace no comprueba nada:** hay programas que los abren solos. Hay que tocar «Sí, avísenme aquí». Sólo sirve el último envío, 24 horas, y si el correo sigue siendo ése.
- **«No es para mí» vale aunque el enlace haya vencido** y dura 90 días [supuesto] para ese restaurante y ese correo. **Quita la comprobación sólo si el correo comprobado es el que rechaza:** quien recibió uno por una letra mal puesta no puede tirar el bueno que se escribió después.
- **Lo levanta antes entrar con esa cuenta,** sólo en los restaurantes donde es dueña. Cuando rechazó a **tres cuentas** distintas [supuesto], a ese correo no se le piden comprobaciones nuevas. No son tres restaurantes: una cuenta puede tener varios, y con una sola cualquiera dejaría a otra persona sin poder comprobar su propio correo.
- **Quien pide necesita un correo verificado en su cuenta.** Sin él no sale nada: los topes van por cuenta, y registrar cuentas sin comprobar no cuesta nada.
- **A quien no ha aceptado nada no le llega un teléfono:** en ese correo y en su página, el nombre y el `slug` van con los enlaces y los teléfonos tachados.
- **Dos huellas:** la exacta comprueba y quita la comprobación; la que iguala `Lupe+1@…` con `lupe@…` cuenta envíos y rechazos. Van con `SECRET_KEY`, porque una dirección se adivina probando: cambiarla olvida lo comprobado y los rechazos.
- **Las alertas ganan un tope por cuenta** [supuesto, de la maestra al aprobarse]: 24 en 24 horas entre todos los restaurantes de un mismo dueño, además de los 24 por restaurante y los 80 de todos; pasado, sale sólo el primero de cada restaurante, como hoy con el tope común. Sin él, dos cuentas falsas bastan para gastar los 80.
- **Topes en 24 horas** [supuestos]: 3 por restaurante, 3 por cuenta, 6 por dirección y 15 entre todos, contados en la base con un candado único. **«Se conectó otro teléfono» gasta de los dos topes de cuenta y de todos:** sin eso, conectar y quitar en bucle acabaría con los correos del día. Pasado el tope, el teléfono se conecta igual y sólo falta ese correo. Cuando se llenan los 15, Sentry lo dice, una vez por hora como mucho.
- **Lo que no gasta de la base lo frena la memoria de cada proceso** [supuestos]: 3 direcciones que Resend no acepta por cuenta en 24 horas, 3 repeticiones de un envío que no se sabe si salió y 6 llamadas por minuto entre todos.
- **No garantizan caber en los 100 diarios de Resend:** 80 de alertas, 24 del resumen a Carta, 15 de éstos y 15 de bajas (ADR-024 §5) son **134** aunque revise un solo proceso. La cuenta es una y vive en la cabecera de `alertas.py`. Éstos se cuentan en la base; los demás, por proceso, así que con dos pueden ser más. Las notificaciones no dependen de esa cuota.

**Si el correo cambia, o lo rechazan la primera vez y sigue siendo el de ahora**, a los teléfonos les llega una notificación.

### 8. Encender y volver atrás

- **Todo nace apagado:** sin `AVISOS_LLAVE` no hay botón ni envíos. Quitarla es la marcha atrás más corta.
- **Tras un Rollback** vuelve el correo de antes. Su arranque puede quitar el worker a quien abra el panel; al avanzar, el servicio contesta 410, sale el correo y el panel ofrece activar otra vez. Quien no tenga correo comprobado se queda sin aviso mientras tanto.
- **T-4.58 sale en una versión propia, antes que lo demás.** Volver a una versión anterior a ella obliga a quitar antes `RESEND_API_KEY`, porque les escribiría a correos sin comprobar: serían los dos avisos a la vez.
- **Si el archivo del worker falta o llega otra cosa**, el instalado sigue funcionando [medido].
- **Migraciones sólo de expansión.** Ningún estado nuevo de sesión ni de miembro: `deploy/rollback/v0.1.0.sql` no cambia. Las tablas nuevas entran en `SIN_CANDADO` de `tests/borrado_pruebas.py`: no son historial y se purgan.

### 9. Lo que cuesta

Peor caso: una notificación en cada revisión del día, todos los días, a 2 teléfonos por restaurante [supuesto].

| | 28 restaurantes | 280 restaurantes |
|---|---|---|
| Notificaciones al mes (288 × 2 × 30 por restaurante) | 483,840 | 4,838,400 |
| Salida de red, 4.2 KB cada una (3.2 [medido] + 1 del acuse [supuesto]) | 2 GB · 0.10 USD | 20 GB · 1.02 USD |
| CPU, 8 ms cada una [medido, con el servidor de prueba incluido] | 65 min · 0.03 USD | 10.8 h · 0.30 USD |
| Disco: teléfonos (613 bytes [medido]) y dos días de marcas (126 bytes [medido], 100 comandas olvidadas al día [supuesto]) | 0.7 MB | 7 MB |
| **Total al mes** | **≈ 0.13 USD** | **≈ 1.32 USD** |

Precios: red a 0.05 USD/GB (`deploy/README.md` §8.13) y CPU a 0.0000077 USD por vCPU-segundo (`docs/research/2026-11-13-planes-y-costo-por-restaurante.md`). La documentación leída de Google, Apple y Mozilla no menciona ningún cobro ni pide abrir una cuenta.

**El correo es el que tiene techo.** Con su tope de 24, ese peor caso serían 672 al día con 28 restaurantes. Resend regala 100 al día entre todos, y [el plan siguiente cuesta 20 USD al mes](https://resend.com/pricing).

**Hardware:** no hace falta más servidor, memoria ni disco. Los 28 restaurantes que caben por disco (modelo del 21 de noviembre) no se mueven.

### 10. Primero al personal (enmienda del 25 de diciembre de 2026, B31)

A los 10 minutos se avisa al personal en turno y a los 25 al dueño (Spec 007 §15). Lo de los §3 y §6 (qué viaja, cifrado, llave, destinos) vale igual. Lo que cambia:

| Tema | Decisión |
|---|---|
| **De quién es la suscripción** | Del **aparato autorizado** (ADR-019) y se va con él. No dice de quién: **la sesión abierta es del aparato** (`aparato_personal`: quién y la hora de emisión de su cookie). La escribe la entrada con PIN en la sentencia que ya hacía, tenga o no avisos, y la vacía «Salir», también si se perdió la respuesta de «Entrar» y no hay cookie. Activar exige que la sesión abierta sea la de quien pide: si no, pide el PIN otra vez |
| **A quién se envía** | Se comprueba en cada envío, como la credencial de `/op`: aparato vigente, persona activa, su sello posterior a `sesiones_desde`, sesión sin vencer y restaurante abierto. Nada que limpiar cuando alguien pierde el acceso. «¿Este aparato recibe?» es la misma consulta |
| **Dónde vive el worker** | En su propia carpeta, `/staff/_avisos/`, con el mismo archivo que el del panel. El guion bajo es a propósito: ningún `slug` lo lleva (`PATRON_SLUG`), así que no choca con un restaurante que se llame «Avisos». No manda en `/staff/<slug>`, así que `/sw.js` sigue como está (ADR-016). Lo registra la política `carta` de Trusted Types, que admite ese archivo y `/sw.js` (T-4.71) |
| **«Salir» sin red** | Carta no se entera y la sesión seguiría abierta. «Salir» apunta primero que falta salir (caduca a las 12 h), lo manda con un plazo de 8 s y vuelve a la entrada en el mismo toque. Sin respuesta (o un 408, un 429 o un 5xx) lo dice en la entrada y lo repite al cargar, al volver la red o la pestaña y, con la página a la vista, a los 30 s doblando hasta 5 min [supuesto], hasta que el servidor conteste (un 401 o un 403 del aparato cuentan). Se olvida en cuanto entra alguien, también la misma persona, y «Entrar» espera al que vaya en camino, también al primero. Sin almacenamiento se manda una vez. La suscripción se queda (T-4.71). Mientras no llegue, ese aparato sigue recibiendo |
| **Otra llave** | Al abrir, y al volver la pestaña o la red, la app compara la llave de su suscripción con `llave_publica`. Con otra y el permiso ya dado, estrena una y la guarda sin preguntar; si el navegador exige un toque (en un iPhone, [supuesto] hasta probarlo) queda «Activar avisos». Si guardarla se queda sin respuesta o pide el PIN, se reintenta en la siguiente revisión; cerrada la app, queda el botón. `llave_publica` nula son avisos apagados, no otra llave, y entonces tampoco se explica cómo ponerlos en un iPhone o en un navegador que no puede (T-4.71) |
| **El permiso** | Es de `carta.cooking` entera, también de las páginas del comensal. Sólo lo pide la app del personal, y una prueba vigila que nada de `comensal/` lo haga |
| **El acuse** | Cada suscripción guarda hasta qué revisión confirmó. Calla sólo a ese aparato, y sólo para quien lo tenía cuando la enseñó: a quien entre después le suena. No se añade una fila por comanda y aparato |
| **Cuándo** | En la revisión de T-4.29, cada 5 minutos: suena entre los 10 y los 15. No nace del aviso de la base: la app abierta ya suena al llegar la comanda, y esto es para la que se olvidó |
| **El ícono** | Un manifiesto por restaurante, que sirve la API, con `start_url` en `/staff/<slug>` y su propio `id`. El de `public/` abre `/`, que es la carta. Su `scope` va por prefijo, así que el de `/staff/ceiba` abarca `/staff/ceiba-norte`: sólo decide en qué ventana se abre una dirección, no quién entra, y el `id` distingue las dos apps |
| **Quién cuenta como «puede recibir»** | El aparato en turno cuyo servicio aceptó el aviso en esa revisión, o que ya lo enseñó. No cuenta el que lo rechazó, pidió esperar, contestó un error o **no contestó a tiempo**, ni aquel al que no se llegó a llamar. Si no queda ninguno, o falló el envío entero, al dueño le suena en esa misma revisión: ante la duda, al dueño. En un restaurante con pocos iPhone y Apple colgado, si no, nadie se enteraría hasta los 25. Cuesta que al dueño le suene alguna vez de más. Al aparato se le vuelve a intentar en la siguiente y su suscripción no se quita |
| **El correo** | Construido y apagado: sin `RESEND_API_KEY` no sale. Encenderlo no pide código. Entonces es el respaldo del aviso al dueño, y se cuenta desde sus 25 minutos. Mientras no haya a dónde escribirle a Carta, su resumen sale por el reporte de errores: uno cada 24 horas, y antes si los afectados son al menos el doble que en el último |

**Lo que cuesta.** Con 5 aparatos del personal por restaurante además de los 2 teléfonos del dueño [supuesto], el peor caso de §9 pasa de 0.13 a ≈ 0.46 USD al mes con 28 restaurantes (7 aparatos en vez de 2). No pide más servidor.

**En contra.** En iPhone, el ícono es otra app para el teléfono: hay que autorizarlo una vez más y activar ahí. Y un aparato que se queda sin red no avisa a nadie hasta que vuelve, aunque su servicio haya aceptado el aviso; por eso no calla a los demás y el dueño se entera a los 25.

### 11. Al personal, también en el momento (enmienda del 31 de diciembre de 2026, B72)

Cada comanda nueva y cada llamada de una mesa avisan en segundos a los mismos aparatos de §10 (Spec 007 §16). Los avisos de los 10 y los 25 minutos se quedan. Lo que cambia:

| Tema | Decisión |
|---|---|
| **Cuándo** | Nace de la comanda o de la llamada, ya confirmada en la base, y no de la revisión. Cambia la fila «Cuándo» de §10: la app abierta ya suena, pero con ruido casi no se oye, y en un iPhone una página no puede vibrar |
| **Quién espera** | Nadie: el comensal recibe su respuesta antes. Ningún envío con una transacción o un candado abierto |
| **Si se pierde** | No se repite. De una comanda queda la revisión de los 10 minutos; de una llamada, la app |
| **El acuse** | La del momento no lo lleva. El de §10 calla a ese aparato hasta la revisión que confirmó, y con él la de los 10 minutos no sonaría |
| **Cuántas** | Una por mesa y minuto [supuesto] |
| **Con la app a la vista** | No se enseña donde el navegador lo permite. Safari pide enseñar cada una [por comprobar en el encargo] |

**Lo que cuesta.** Con 200 avisos al día por restaurante a 5 aparatos [supuesto] son 840,000 al mes con 28 restaurantes: ≈ 0.23 USD al mes, con el costo por aviso de §9 y §10. No pide más servidor.

**En contra.** Carta no sabe qué mesa atiende cada quien: vibran todos los que están en turno.

## Alternativas

| Alternativa | Por qué no |
|---|---|
| **Sólo correo comprobado** | Es la opción (b) de `[ACLARAR-1]`: Calvin dijo que en tiempo real no le sirve |
| **Entrar otra vez en la app instalada del iPhone** | Con Google, el SDK de Firebase abre una ventana que ahí no puede seguir [leído en su código]. Pegando el enlace del correo, quien engañe a cualquier dueño para que se lo pegue a él entra a su panel |
| **Que el panel dé el código y el iPhone lo escriba** | Mismos pasos, y «díctame el código que te salió» es el engaño más conocido. Además no reusa lo de los aparatos |
| **Computadoras y tabletas** | Confirman solas en la oficina. Hacían falta tres reglas más para que no callaran al teléfono |
| **Suscripción por restaurante** | Varias filas por teléfono que mantener al día con cada cambio de rol |
| **Reusar `/sw.js` en el panel** | Guarda y contesta páginas: devuelve lo que la Spec 005 quitó |
| **Telegram, WhatsApp, SMS o app nativa** | Otra cuenta, cobro por mensaje o dos tiendas, para un aviso |

## La extensión: computadoras y otros avisos

> El personal dejó de ser una extensión el 25 de diciembre de 2026 (§10). Esta lista es lo que se había anotado antes de diseñarlo; donde difiera, manda §10.

Para avisar **al personal con la app cerrada** cambiaría:

- **De quién es.** La tablet es del restaurante: la suscripción colgaría del aparato autorizado (ADR-019) y se iría con su baja.
- **Cuándo sale.** Al mesero le sirve en segundos: nacería del aviso de la base (ADR-018), no de la revisión.
- **Dónde vive.** `/staff` está en `carta.cooking`, donde manda `/sw.js` y el permiso se comparte con las páginas del comensal.
- **A quién.** Carta no sabe quién está de turno: a Marisol le sonaría en su día libre.
- **Qué avisa.** Además de las comandas, una mesa sin movimiento (AC-30.13 y AC-30.14 de la Spec 001), que sonará sólo con la app abierta (T-4.56).

Cambiaría el punto 7 del ADR-018. **Para el dueño en su computadora** haría falta decidir que recibe sin confirmar, y añadir el servidor de Microsoft.

**Lo que queda listo sin costo:** el cifrado y el envío viven en su propio módulo, sin saber de dueños, y el worker enseña lo que diga el aviso.

## Consecuencias

**A favor:** el dueño se entera sin tener nada abierto, cuesta centavos, y un aviso perdido se nota y se cubre.

**En contra:**
- **En iPhone hay que instalar una página y escribir un código y un número.** Es una vez por teléfono.
- **Al tocar el aviso en iPhone no se llega a Pedidos,** sino a la página de avisos, que dice cómo seguir.
- **Un teléfono que confirma calla a los demás**, aunque esté en silencio o en un cajón.
- **Depende de tres empresas** que pueden retrasar o tirar un aviso. Por eso existe el acuse.
- **Chrome puede retirar solo el permiso** a un sitio con muchos avisos y poco uso [fuente: Google]. Sale el correo y el panel lo dice.
- **Un correo comprobado con el botón sigue recibiendo aunque su dueño deje el restaurante,** hasta que alguien lo cambie en Ajustes.
- Más rutas de `/admin` que contestan sin token (pedir código, «¿sigo conectado?», acuse y las del enlace), con su límite por dirección de red.

## Verificación

La spec tiene un escenario por criterio (§4) y las tareas, sus comandos y mutaciones (§9). Antes de encenderlo en producción: un iPhone y un Android reales en staging, con la lista de la spec, §6.
