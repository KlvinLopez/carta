# ADR-025 — Carta avisa al dueño fuera del panel: notificación en su teléfono y, si ningún teléfono la confirma, correo a un buzón comprobado

**Estado:** propuesta · **Fecha:** 2026-12-23 · **Enmienda, si se aprueba:** [ADR-018](ADR-018-entrega-por-eventos.md) (punto 7), [ADR-023](ADR-023-panel-en-su-subdominio.md) §4, [02 §6 y sus dos tablas](../../plan/02_Arquitectura_v1.md), `CLAUDE.md` y la Spec 005 · **No cambia:** ADR-012, ADR-016 ni ADR-019; la línea de eventos sigue igual · **Especificación:** [Spec 007](../../specs/007-avisos-al-dueno/spec.md) (US-45) · **Decisiones:** B17, B21 y B22 del registro

> De dónde sale cada cifra: **[medido]** es de los guiones locales del 23 de diciembre de 2026 (spec, §11); **[fuente]** es documentación oficial leída ese día, con su enlace en la spec, §12; **[supuesto]** es juicio y su dato por conseguir está en la spec, §10.

## Lo que choca con lo ya escrito

1. **«Sin push».** Lo dicen el ADR-018, 02 §6 y `CLAUDE.md`. Se cambia sólo para el dueño (§1).
2. **«El panel no registra *service worker*».** Lo dice el ADR-023, aprobado el 23 de diciembre, y T-4.40 está por construirlo. Sin uno, Chrome no enseña notificaciones. Vuelve uno que sólo recibe avisos (§2).
3. **«Instalar el panel como app» está fuera de alcance** en la Spec 005 §11. En iPhone es requisito [fuente: WebKit].
4. **B21 dice «correo de respaldo para quien no tenga notificación».** No basta: que Google o Apple acepten un aviso no quiere decir que llegó [fuente: RFC 8030]. El respaldo cubre también a quien la tiene y no la recibió (§5).
5. **La Spec 005 les promete a los dueños que Carta nunca pedirá «que nos mandes o pegues un enlace»** (§6.5). En la app instalada del iPhone puede hacer falta pegarlo. Es `[ACLARAR-4]`.
6. **La Spec 006 manda el correo de baja también al correo del restaurante** (T-4.47), que hoy nadie ha comprobado. Choca con B22: al entrar T-4.58, ese correo va a la cuenta con la que se entró y al del restaurante sólo si está comprobado.

## Contexto

T-4.29 avisa por correo al dueño cuando una comanda lleva más de 10 minutos sin atender (G1). Calvin contestó que en tiempo real prefiere una notificación en el teléfono (B21), y que no se escriba a un buzón que nadie ha comprobado (B22). En producción el correo sigue apagado hasta que B22 esté (P8).

El panel ya avisa por eventos, pero sólo con la página a la vista. Doña Lupe está en su casa con el teléfono en la bolsa: ahí no llega nada.

## Decisión

### 1. La notificación es otra vía; la línea de eventos no se sustituye

La línea pone al día una pantalla abierta. La notificación llama a quien no la está viendo. Una sólo lleva la versión; la otra lleva una frase. Ninguna depende de la otra.

| Documento | Hoy dice | Dirá | Se queda |
|---|---|---|---|
| ADR-018, punto 7 | «Con el teléfono bloqueado o la app en segundo plano no llega nada, y está bien» | «…no llega nada **por la línea**, y está bien. Al dueño le llega además una notificación por las comandas sin atender (ADR-025)» | La app cierra la línea al ocultarse y se pone al día al volver |
| ADR-018, punto 7 | «El push para el mesero con la pantalla bloqueada **no entra ahora**» | Igual | Todo |
| `CLAUDE.md` (T-3.7) | `GET /admin/eventos/{rid}`, «la única ruta de `/admin` sin token» | «una de las rutas de `/admin` sin token, con el acuse de una notificación y las del correo de comprobación (ADR-025)» | El pase de la línea |
| `CLAUDE.md`, Arquitectura | «Sin WebSockets ni push.» | «Sin WebSockets. Push sólo para avisar al dueño (ADR-025).» | «nada con la página oculta»: habla de la línea |
| 02 §6, punto 5 | «Sin push en la v1.» | «El push sólo avisa al dueño de comandas sin atender (ADR-025).» | El resto del punto |
| 02, fila «Notificaciones» | «Ninguna *push*: la línea de avisos cubre al comensal y al personal con la app en primer plano» | «Al dueño, push y correo de respaldo (ADR-025). Al comensal y al personal, sólo la línea, con la app en primer plano» | «Push web para el personal (spec futura)» |
| 02, fila «Tiempo real», y decisión 13 de `docs/plan/README.md` | «push para el mesero… spec aparte» | Igual | Todo |
| ADR-023, §4 | «…y el panel sin *service worker*»; «El panel no registra *service worker*, y al arrancar quita el que encuentre con sus cachés» | «…y el panel con uno que sólo recibe avisos»; «El panel registra sólo el de avisos, y al arrancar quita **cualquier otro**, con sus cachés» | Nada del panel se guarda ni se sirve desde el teléfono |
| Spec 005, escenario de AC-43.14 | «no queda nada instalado en el panel» | «no queda nada **de esa versión** en el panel» | El criterio |
| Spec 005, §11 | «Instalar el panel como app» fuera de alcance | Sale de la lista | El resto |

### 2. La pieza mínima en `panel.carta.cooking`

**Un archivo propio, `/admin/avisos/worker.js`, que sólo manda en `/admin/avisos/`.** En esa carpeta no hay ninguna página, así que nunca controla una pantalla. Escucha dos cosas: llegó un aviso, y alguien lo tocó. No escucha `fetch`, no usa cachés y no importa nada.

Como no controla la ventana del panel, no puede moverla de página [medido: `navigate()` da error]. Al tocar el aviso le manda un mensaje y la trae al frente, y es el panel quien abre Pedidos [medido]. Si no hay ventana abierta, abre una. Por lo mismo, en el panel `navigator.serviceWorker.ready` no se cumple nunca: hay que esperar al registro propio.

**Un manifiesto propio del panel** (`/admin/panel.webmanifest`): se llama «Carta Panel», abre en Pedidos y vive en `/admin`. El de la carta sigue abriendo la carta.

Lo que la Spec 005 ganó se conserva:

| Lo ganado | Por qué sigue |
|---|---|
| Nada viejo guardado | El worker no puede contestar páginas: ni escucha `fetch` ni controla ninguna [medido: al recargar, la página no tiene controlador] |
| Despliegue inmediato | Las pantallas llegan siempre de la red. El archivo del worker sale `no-cache`, como `/sw.js` |
| Marcha atrás inmediata | Las pantallas, sí. Los avisos vuelven al correo (§8) |
| Trusted Types (T-4.42) | El panel lo exigirá sin lista de políticas. Se añade una, `carta-avisos`, que sólo acepta esa dirección [medido: sin política el registro falla; con ella pasa] |
| Reparto que niega por omisión | Los dos archivos entran en la tabla, sólo en la dirección del panel |

**El que hoy está en `carta.cooking` no se toca.** Sigue sirviendo a comensales y personal. El permiso de notificaciones es por dirección, así que **a un comensal nunca se le puede pedir**: es una razón más para mudar el panel primero.

**La limpieza pasa a ser por alcance.** `liberarServiceWorker` quita hoy todos los que encuentra. Eso borraría también la suscripción: al quitar un worker cuyo alcance no es `/`, el navegador la desactiva [fuente: W3C, Push API §3.4.3]. Quitará los demás y dejará el de avisos.

### 3. Qué viaja y qué se ve

Va cifrado de punta a punta (RFC 8291): sólo lo leen Carta y ese navegador. Google, Apple, Mozilla o Microsoft ven a qué aparato va, cuándo y cuánto pesa. No ven el texto.

> **3 comandas sin atender · La Ceiba**
> La más antigua: mesa 7, desde las 21:04.

- **Nunca lleva** alias, platillos, importes, notas ni quién atiende. Tampoco va a la cabecera `Topic`, que viaja sin cifrar: ahí va una huella del restaurante.
- **Cuenta todas las que siguen sin atender**, no sólo las nuevas: sustituye a la anterior y no puede esconder nada.
- **Dice la hora, no los minutos.** «Desde las 21:04» sigue siendo cierto si alguien la lee tarde.
- **Va con urgencia alta** (`Urgency: high`). Sin decirlo es normal, y un Android quieto en una bolsa puede retrasarla [fuente: [Google](https://firebase.google.com/docs/cloud-messaging/android/message-priority)].
- **La nueva sustituye a la anterior** del mismo restaurante y vuelve a sonar [medido en Chromium].
- **En la pantalla bloqueada se lee**, salvo que la persona lo oculte. iPhone y Android dejan elegirlo por app [fuentes: Apple y Google]. En un iPhone con Face ID puede que el texto salga sólo al reconocer la cara [por ver en el teléfono de Calvin]. Es `[ACLARAR-2]`.
- **El formato es el declarativo de Safari** (`web_push: 8030`, con `mutable: true`). Desde iOS 18.4 el iPhone enseña el aviso aunque el worker falle. Exige título y `navigate`, la dirección que se abre al tocarlo. Los demás lo leen como un JSON cualquiera. Con ese formato, Safari entrega el contenido en `event.notification` y deja `event.data` vacío [fuente: W3C]: el worker lee las dos formas y el acuse viaja en `notification.data`.

### 4. De quién es la suscripción

**Es de una persona en un navegador.** No se guarda para qué restaurante es: en cada envío se busca quién es dueño activo (`permisos.ROLES_DUENO`) de un restaurante activo.

**Cada vez que se abre el panel** en un navegador con suscripción, le pregunta al servidor si sigue viva y si es de quien entró. **Sólo un «no» claro la quita del navegador.** Un error, la falta de red o las notificaciones apagadas no tocan nada.

El navegador recuerda además, en su propia memoria, que ahí estaba activado; se borra con «Salir». Con esa marca, la tarjeta dice «Este teléfono ya no recibe avisos» y ofrece activarlo otra vez, también si Chrome retiró el permiso o un Rollback quitó el worker. Nunca lo reactiva sola.

| Qué pasa | Qué hace Carta |
|---|---|
| Toca «Salir» | Quita la suscripción en el servidor y en el navegador. Con que una de las dos salga, basta |
| La sesión caduca sin tocar «Salir» | Sigue avisando: que se venza una sesión no puede callar los avisos |
| Entra otra cuenta en ese navegador, sea dueña o no | La pregunta de arriba contesta que no es suya, y se quita |
| Pierde el rol, o el restaurante se da de baja (Spec 006) | Deja de recibir en la revisión siguiente, sin tocar ninguna fila. Si vuelve, recibe otra vez |
| El servicio contesta 404 o 410 | Se borra la fila. El panel lo dirá la próxima vez que se abra |
| Presta o pierde el teléfono | Quien lo tenga ve los avisos. Desde otro aparato: Ajustes → Avisos → Quitar |
| Activa más de 5 aparatos [supuesto] | El nuevo sustituye al que lleva más tiempo sin confirmar |
| El servicio lo rechaza tres revisiones seguidas, sin decir que ya no existe | El aparato descansa: se intenta una vez por hora [supuesto], y mientras tanto cuenta como si no estuviera, así que el correo sale sin esperar. No se borra |

**Dos tablas:**
- **`suscripcion_aviso`:** persona, dirección y su huella (única), las dos llaves públicas del navegador, qué llave de Carta usó, si es teléfono, su nombre («Chrome en Android», de una lista cerrada), cuándo confirmó por última vez, cuántos fallos seguidos lleva y hasta cuándo esperar. **Teléfono es sólo un iPhone o un Android que se anuncia como móvil.** Una tablet no: puede ser la del local.
- **`aviso_enviado`:** en qué revisión salió, restaurante, por dónde, a qué aparato y si era teléfono, **qué comandas llevaba**, la hora, qué contestaron, la huella del acuse y la hora de confirmación. Se escribe **antes** de enviar. Si el aparato se borra, la fila se queda sin él (`ON DELETE SET NULL`): borrarla olvidaría lo ya avisado.

Ninguna es historial: la primera se borra de verdad y la segunda se purga a las 48 horas. Las dos entran en `SIN_CANDADO` de `tests/borrado_pruebas.py`.

**La dirección la manda el navegador, y es una URL.** Quien la escriba a mano podría hacer que Carta llame a donde quiera. Sólo se admiten `https`, puerto 443, sin usuario ni contraseña, y estos destinos [fuentes: Google, Mozilla, Apple y Microsoft]:

`fcm.googleapis.com` · `updates.push.services.mozilla.com` · `*.push.apple.com` · `*.notify.windows.com`

La lista se comprueba al guardar **y** al enviar. Sin redirecciones, sin proxy del entorno y con 5 s de plazo [supuesto]. La llave del navegador se valida como punto de la curva. Con lista cerrada no hace falta fijar la IP, como sí se hace con el logo: nadie de fuera controla esos nombres. El servidor rechaza (409) una dirección que ya es de otra persona; el panel la quita del navegador y pide otra.

**La dirección es un secreto** [fuente: RFC 8030 §8.3]: nunca sale en el log, en Sentry, en `/metrics` ni en una respuesta. **Hoy saldría:** `httpx` escribe en el log la dirección completa de cada petición [medido con la configuración del repositorio], y `app/core/registro.py` tiene que callarlo. De una rechazada se anota sólo el nombre del servidor, recortado.

### 5. Notificación y correo juntos

La revisión sigue siendo la de T-4.29: un solo proceso, cada 5 minutos más lo que tarde la anterior.

**Una comanda está avisada** cuando un teléfono confirmó **un envío que la llevaba**, o cuando el servicio de correo aceptó uno que la llevaba. La confirmación de una computadora cuenta sólo si no hay ningún teléfono activado **ni** correo comprobado.

Para confirmar, el worker manda un acuse de un solo uso que venía cifrado dentro del aviso, al enseñarlo.

| Revisión | Qué sale por cada comanda sin atender y sin avisar |
|---|---|
| **La primera** | Notificación a todos los aparatos de los dueños. Caduca a los 4 minutos, antes de la revisión siguiente |
| **La primera, sin ningún teléfono activado o si el servicio los rechazó todos** | También el correo, sin esperar |
| **Las siguientes** | El correo |
| **Las siguientes, si el correo no se puede mandar** (sin comprobar, tope, servicio caído) | Otra vez la notificación, en cada revisión |

Se repite hasta que quede avisada, alguien la atienda o se llegue al tope.

**Todo se decide leyendo la base, no la memoria.** El acuse lo puede recibir el otro proceso, y un despliegue a la mitad borraría lo que se estaba esperando. Y el acuse vale para un envío, no para el aparato: si no, el de un restaurante daría por avisado al otro.

**Una computadora recibe, pero no calla al correo ni al teléfono.** La de la oficina confirmaría sola un sábado en la noche.

Se probó con un modelo: 20,000 noches al azar, una dueña con dos restaurantes, 278,329 comandas, el teléfono sin red a ratos, el correo caído a ratos y un acuse perdido de cada cien [medido]. «Sin aviso» cuenta las comandas que siguieron sin atender al menos dos revisiones, tuvieron por dónde salir y no le llegaron a la dueña:

| Regla | Sin aviso | Con los dos |
|---|---|---|
| **La propuesta** | **23** | **992** |
| La propuesta, sin perder ningún acuse | 23 | 0 |
| Que la computadora calle al teléfono si no hay correo comprobado | 4,382 | 992 |
| Que la computadora también detenga el correo | 31,108 | 627 |
| Que el acuse valga para el aparato y no para el envío | 12,464 | 798 |
| Guardar la espera en memoria, con reinicios al azar | 49 | 53,688 |
| Dar por entregado lo que el servicio aceptó | 77,360 | 0 |
| No repetir la notificación si el correo falla | 464 | 1,010 |

- **Las 23 son un solo caso:** el teléfono casi sin red mientras el servicio de correo está caído.
- **Las 992 son acuses perdidos:** el teléfono la enseñó y Carta no lo supo. Mejor dos que ninguno.
- **El modelo no cubre** los topes, los rechazos del servicio, un correo que rebota, un proceso que muere al enviar ni dos teléfonos. Eso lo prueban las tareas, sobre el código.

**El precio:** con el teléfono apagado, el correo llega 5 minutos después que hoy.

**Los límites, dichos:** el acuse dice que un teléfono la enseñó, no que Doña Lupe la leyó. Y un correo aceptado puede rebotar: si pasa mientras su teléfono no tiene red, esa comanda se queda sin aviso. Es poco probable en un buzón que alguien ya comprobó, y los rebotes se siguen mirando en Resend.

**El correo conserva la repetición segura de T-4.29.** Si no se sabe si salió, se repite la misma fila, con el mismo texto y la misma `Idempotency-Key`, tres veces como mucho. Para eso la fila guarda el texto, que se borra al ser aceptado; nunca guarda la dirección. Mientras no conste aceptado, la comanda no está avisada y la notificación se repite.

**Los topes,** en 24 horas corridas y contados en la base, así que un despliegue no los duplica. Cuenta lo que salió o quizá salió, una vez por fila; lo que con seguridad no salió no gasta:

| Tope | Hoy | Con esto | Por qué |
|---|---|---|---|
| Notificaciones por restaurante | — | 72 revisiones con aviso [supuesto]; pasado, correo | No hay cuota que repartir. Cubre 6 horas seguidas |
| Correos por restaurante | 24 por proceso | 24 | Igual, sin duplicarse |
| Correos de aviso entre todos | 80 por proceso | 80 | Igual, sin duplicarse. Pasado, sale el primero de cada restaurante, como hoy |
| Correos de comprobación | — | 15 entre todos; por restaurante y por cuenta, 3; por dirección, 6 [supuestos] | §7 |

**No garantizan caber en los 100 al día de Resend:** a 80 y 15 se suman el primero de cada restaurante, el resumen a Carta y los de baja (ADR-024 §5). Si la cuota se acaba, la notificación se repite.

El reparto sigue igual: primero quien menos avisos lleva. Las notificaciones salen de 8 en 8 [supuesto], con 30 s de los 60 de la ronda. Lo que no salió se intenta en la siguiente.

**Los fallos.** Cada aparato responde sólo por sí mismo: **una suscripción mala no puede apagar a las demás, y un error de Carta no puede borrarlas.** Con uno o dos teléfonos en el piloto, no hay forma de saber de quién fue la culpa.

| Respuesta | Qué se hace |
|---|---|
| 2xx | Se espera el acuse |
| 404, 410 | Se borra la suscripción. Son las únicas que la borran |
| Cualquier otro 4xx, salvo 429 | Ese aparato queda fuera de la revisión. A la tercera seguida, descansa (§4) |
| 429 | Ese aparato espera lo que diga `Retry-After` |
| 5xx, sin respuesta | Quizá salió. Se espera el acuse |

Si falla un aparato que ya había confirmado antes, sale **un** evento de Sentry por revisión, con el servicio y el código y sin decir de quién es: es la señal de que la culpa puede ser de Carta.

### 6. La llave de Carta (VAPID)

- **Es un número al azar de 32 bytes**, en una variable: `AVISOS_LLAVE`. Calvin la saca con el mismo comando de PowerShell que ya usa para `SECRET_KEY`. De ella se calcula la parte pública, que el panel pide al servidor: no hay segunda variable que pueda quedar distinta [medido].
- **Una para staging y otra para producción**, selladas en Railway. Sin la variable, las notificaciones están apagadas y todo sale por correo.
- **Cambiarla apaga todas las suscripciones**: cada una vale sólo para la llave con la que nació [fuente: RFC 8292 §4]. Cada fila guarda la huella de la suya, así que las viejas no se intentan, sale el correo y el panel ofrece «Volver a activar». Al hacerlo quita primero la suscripción vieja: el navegador no deja cambiarle la llave [fuente: W3C].
- **Robarla no basta para escribirle a nadie**: harían falta además la dirección y las llaves de cada navegador. Robar la base tampoco, sin la llave.
- **La firma se reutiliza 12 horas**, en memoria. Apple pide no renovarla más de una vez por hora y no admite más de un día [fuente].
- **El contacto que pide el estándar es la dirección del panel**, no el correo de nadie.

**El cifrado se hace a mano, con `cryptography`, `PyJWT` y `httpx`, que Carta ya trae.** Son unas 30 líneas. Dieron byte por byte el ejemplo del RFC 8291, y otra librería (`http-ece`) descifró lo que produjeron [medido].

| Alternativa | Por qué no |
|---|---|
| `pywebpush` 2.5.0 (MPL-2.0, un solo mantenedor) | Añade 10 paquetes con él, entre ellos otro cliente HTTP. No comprueba la dirección, no trae plazo y sigue redirecciones: habría que rodearlo. `uv audit` no le encontró avisos |
| `webpush` 1.0.6 (MIT) | Sólo arma el mensaje, que es lo que ya hacen esas 30 líneas |
| SDK de Firebase Cloud Messaging | SDK propietario (regla dura 13, ADR-012), y Web Push no lo pide |

El ejemplo del RFC tiene forma de llave: en las pruebas se arma de mitades (T-4.10).

### 7. El correo comprobado (B22). Va primero y no depende de lo demás

- **Comprobado quiere decir que la huella guardada coincide con el correo de Ajustes.** Si el correo cambia, deja de coincidir sin que nadie tenga que acordarse, también si lo cambia una versión anterior después de un Rollback.
- **Si es el de la cuenta con la que entra**, se comprueba solo. El token de Firebase trae `email` y `email_verified`; se exige `true`. El correo del token no se guarda. `IdentidadFirebase` lo entregará también para T-4.47: quien entre primero lo escribe.
- **Si es otro**, sale un correo con un botón. El enlace lleva después de `#` un pase firmado con ese envío, el restaurante y la huella del correo, así que se entiende aunque la fila ya no esté. Lo que va después de `#` no llega al servidor ni a sus registros.
- **Sólo comprueba el último envío**, dentro de 24 horas y si el correo sigue siendo ése. Cambiarlo y volver al de antes no revive un enlace viejo.
- **Abrir el enlace no comprueba nada.** Hay programas de correo que abren solos los enlaces. Hay que tocar «Sí, avísenme aquí».
- **«No es para mí» vale con cualquier enlace que Carta haya firmado**, aunque ya venciera o el correo haya cambiado: si no, quien molesta lo cambiaría justo después de mandarlo.
- **Rechaza a ese restaurante, no a todos.** Si alguien pone `hola@laceiba…` en un restaurante falso y lo rechazan, La Ceiba no puede perder su respaldo. Al restaurante rechazado sí se le quita la comprobación, si la tenía. Con tres rechazos de restaurantes distintos [supuesto], a ese correo ya no se le piden comprobaciones nuevas; los que ya lo tenían comprobado siguen.
- **Un rechazo dura 90 días** [supuesto] y lo levanta antes entrar con esa cuenta. Sin salida, un empleado que se fue dejaría a La Ceiba sin su buzón para siempre.
- **Para contar y rechazar, `Lupe+1@…` es `lupe@…`.** Los puntos de Gmail no se igualan.
- **Los envíos se cuentan en la base** (`comprobacion_correo`), con un candado único para contar y anotar: diez peticiones a la vez leerían todas cero. La fila se purga a las 24 horas; un rechazo, a los 90 días.

### 8. Encender y volver atrás

- **Todo nace apagado:** sin `AVISOS_LLAVE` no hay botón ni envíos. Quitarla es la marcha atrás más corta.
- **Tras un Rollback**, la versión anterior no manda notificaciones y vuelve el correo de antes. Su arranque puede quitar el worker de avisos, y con él la suscripción de quien abra el panel. Al avanzar, el envío recibe 410, sale el correo y el panel ofrece volver a activar. **Quien no tenga correo comprobado se queda sin aviso** mientras tanto.
- **Si el archivo del worker falta o llega otra cosa**, el instalado sigue funcionando [medido con un 404 y con una página HTML en su lugar].
- **Migraciones sólo de expansión.** Ningún estado nuevo de sesión ni de miembro: `deploy/rollback/v0.1.0.sql` no cambia.

### 9. Lo que cuesta

Peor caso: cada restaurante llega a su tope todos los días del mes, con 2 aparatos [supuesto].

| | 28 restaurantes | 280 restaurantes |
|---|---|---|
| Notificaciones al mes (72 × 2 × 30 por restaurante) | 120,960 | 1,209,600 |
| Salida de red, 4 KB cada una (3 KB [medido] + 1 KB del acuse [supuesto]) | 0.48 GB · 0.02 USD | 4.8 GB · 0.24 USD |
| CPU, 5.6 ms con conexión nueva [medido, con el servidor de prueba incluido] | 11 min · 0.01 USD | 1.9 h · 0.05 USD |
| Disco: aparatos (811 bytes [medido]) y dos días de envíos (477 bytes [medido]) | 3.9 MB | 39 MB |
| **Total al mes** | **≈ 0.03 USD** | **≈ 0.30 USD** |

Precios: red a 0.05 USD/GB (`deploy/README.md` §8.13) y CPU a 0.0000077 USD por vCPU-segundo (`docs/research/2026-11-13-planes-y-costo-por-restaurante.md`). La documentación leída de Google, Apple, Mozilla y Microsoft no menciona ningún cobro, y ninguno pide abrir una cuenta.

**El correo es lo que no crece.** Ese mismo peor caso serían 672 correos al día con 28 restaurantes (24 cada uno). El plan gratis de Resend deja 100 al día entre todos, y el siguiente cuesta [20 USD al mes](https://resend.com/pricing). Hoy los topes lo impiden: no se paga, pero tampoco salen. Con la notificación primero, el correo queda para cuando el teléfono no confirma.

**Hardware:** no hace falta más servidor, memoria ni base. Cifrar un aviso cuesta 0.09 ms y firmar 0.04 ms [medido]. El tope de 28 restaurantes por disco del modelo del 21 de noviembre no se mueve.

## Alternativas

| Alternativa | Por qué no |
|---|---|
| **Sólo correo comprobado** | Calvin lo descartó para el tiempo real. Queda de respaldo |
| **Notificación y correo siempre** | Dos avisos por lo mismo, y los 100 correos del día se acaban igual |
| **Dar por entregado lo que el servicio aceptó** | En el modelo, más de una de cada cuatro comandas se queda sin aviso |
| **Worker con alcance `/admin`** | Controlaría las pantallas sin ganar nada, y chocaría con el que deja un Rollback |
| **Reusar `/sw.js` en el panel** | Guarda y contesta páginas: devuelve justo lo que la Spec 005 quitó |
| **Suscripción por restaurante** | Hasta tres filas por aparato que mantener al día con cada cambio de rol. Buscar al dueño al enviar no puede quedar viejo |
| **Telegram, WhatsApp o SMS** | Otra cuenta para el dueño o cobro por mensaje, y un proveedor propietario |
| **App nativa** | Dos tiendas y dos programas más, para un aviso |

## La extensión: avisar al personal con la app cerrada

No se diseña aquí. Lo que cambiaría:

- **De quién es.** La tablet es del restaurante: la suscripción colgaría del aparato autorizado (ADR-019), no de una persona, y se iría con su baja o a los 3 días sin uso.
- **Cuándo sale.** Al mesero le sirve en segundos, no en la revisión de cada 5 minutos: nacería del aviso de la base (ADR-018), con otro volumen y otros topes.
- **Dónde vive.** `/staff` está en `carta.cooking`, donde ya manda `/sw.js` y donde el permiso se comparte con las páginas del comensal. Haría falta un worker con alcance `/staff/avisos/` y pedir el permiso sólo ahí.
- **A quién.** Carta no sabe quién está de turno. Sin eso, a Marisol le sonaría en su día libre. Los sonidos por zona están en A21.
- **Qué avisa.** Además de las comandas, una mesa sin movimiento (AC-30.13 y AC-30.14 de la Spec 001), que hoy suena sólo con la app abierta.
- **Qué documento.** El punto 7 del ADR-018, que hoy dice que al personal no le llega nada con el teléfono bloqueado.

**Lo que queda listo sin costo:** el cifrado y el envío viven en su propio módulo, sin saber de dueños; el worker enseña lo que diga el aviso; el nombre de la tabla no dice «dueño».

## Consecuencias

**A favor:** el dueño se entera sin tener nada abierto, cuesta centavos, y un aviso perdido se nota y se cubre.

**En contra:**
- **En iPhone hay que instalar y volver a entrar.** La app instalada no comparte la sesión con Safari [fuente: WebKit]. El enlace del correo se abriría en Safari, y la ventana de Google puede no funcionar ahí: el SDK de Firebase la abre sin poder seguirla [leído en su código]. T-4.60 añade «pegar el enlace» sólo en la app instalada (`[ACLARAR-4]`) y se detiene hasta probarlo en un iPhone de verdad.
- **Depende de cuatro empresas** que pueden retrasar o tirar un aviso. Por eso existe el acuse.
- **Chrome puede quitar solo el permiso** a un sitio con muchos avisos y poco uso, salvo si está instalado [fuente: Google]. Por eso se sugiere instalar también en Android.
- **Con Chrome en una computadora, llega sólo si el navegador sigue abierto** [fuente: web.dev].
- Más rutas de `/admin` que contestan sin token, con su límite por dirección de red.

## Verificación

La spec tiene un escenario por criterio (§4) y las tareas, sus comandos y mutaciones (§9). Antes de encenderlo en producción: un iPhone, un Android y una computadora reales en staging, con la lista de la spec, §6.
