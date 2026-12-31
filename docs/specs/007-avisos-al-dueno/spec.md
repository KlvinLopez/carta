# Spec 007 — Avisos al dueño fuera del panel

**Fecha:** 2026-12-23 · **Estado:** aprobada (Calvin, 23-dic-2026: «Todo, antes del piloto», B25, con sus diez decisiones de §14); **enmendada el 25-dic-2026 con B31: primero al personal, §15** · **Pedida por:** Calvin (tarjetas B21, B22 y B31) · **Historia:** US-45 (nueva) · **ADR:** [ADR-025](../../mvp/adr/ADR-025-avisos-fuera-del-panel.md) (aceptada) · **Base:** T-4.29 (el correo de hoy), Spec 005 (el panel en su dirección)

---

## 0. En una página

> **Enmienda del 25 de diciembre de 2026 (B31, §15).** A los 10 minutos le suena al **personal en turno**; al dueño, a los 25. El correo se queda construido y **apagado**: no se abre la cuenta de Resend. Lo de abajo describe el aviso al dueño: léelo con 25 minutos donde dice 10, y sin la columna del correo mientras siga apagado.

**Preguntaste si se puede avisar al dueño con una notificación en su teléfono, y si eso afecta los números de infraestructura y hardware.** Se puede, y no los mueve: en el peor caso, 13 centavos de dólar al mes con 28 restaurantes ([cuentas](../../mvp/adr/ADR-025-avisos-fuera-del-panel.md), §9). No pide más servidor ni disco. El límite está en el correo: 100 al día gratis entre todos los restaurantes; el 101 no sale.

**Cómo se ve.** Sábado. Tres mesas piden poco después de las 21:00 y nadie las atiende. Doña Lupe está en su casa y su teléfono, bloqueado, suena a las 21:15:

> **3 comandas sin atender · La Ceiba**
> La más antigua: mesa 7, desde las 21:04.

**Quién se entera, cuándo y por dónde:**

| Su teléfono | 21:15 | 21:20 | Después |
|---|---|---|---|
| Encendido | Suena | — | Si se atrasa otra mesa, suena otra vez |
| En silencio | Aparece sin sonar | — | — |
| Sin red hasta las 21:27 | — | Correo | Suena al volver la red |
| Apagado | — | Correo | Insiste cada 5 minutos hasta que atiendan o pasen 6 horas |
| No conectó ninguno | Correo | — | — |
| Ninguno, y sin correo comprobado | Nadie | Nadie | Se lo dice su panel, y a ti te llega un aviso sin datos del pedido |

El teléfono le confirma a Carta que enseñó el aviso, y ahí se detiene todo. **En silencio también confirma:** Carta no puede saber si alguien lo vio.

**Qué cambia para el dueño:**
- **En Android:** toca «Activar» en su panel. Nada que instalar.
- **En iPhone:** pone un ícono, «Carta Avisos», y lo conecta escribiendo un código en su panel. Una sola vez, y puede hacerlo todo en ese iPhone.
- **El correo** ya no se manda a ciegas: si no es el de su cuenta, quien lo recibe toca un botón.

**Lo que falta ver en teléfonos de verdad:** que lleguen, en un iPhone y en un Android. Lo pruebas tú antes de la última tarea (§6).

**Decidido (Calvin, 23 de diciembre):** (a), todo antes del piloto. Las dos opciones que tuvo delante:

| | Qué ganas | Qué pierdes |
|---|---|---|
| **(a) Todo, antes del piloto.** Lo recomiendo | El primer restaurante real ya se entera en el teléfono | Son cuatro tareas. Tres no empiezan hasta que el panel cambie de dirección (tus pasos de P11) |
| **(b) Por ahora, sólo el correo con botón** | Una tarea, y puede empezar ya | En el piloto el aviso sigue siendo un correo, que dijiste que no sirve en tiempo real |

Con (a) quedaron aprobadas también las diez decisiones de §14.

---

## 1. Problema

Desde T-4.29, Carta le escribe al dueño cuando una comanda lleva más de 10 minutos sin atender. Tiene dos fallas:

- **El correo no se ve a tiempo.** Doña Lupe lo revisa el domingo.
- **Nadie sabe de quién es el buzón.** Una letra mal puesta le manda los pedidos de La Ceiba a un desconocido. En producción el correo sigue apagado por eso.

**Resultado esperado.** El dueño se entera en su teléfono en la revisión siguiente (cada 5 minutos), o por correo una después. Mueve G1 (comandas perdidas, meta 0).

> **US-45** — Como dueña, quiero que mi teléfono me avise cuando una mesa lleva demasiado sin que la atiendan, para llamar al restaurante antes de que se vayan.

---

## 2. Lo que ve cada quien

**Pantallas revisadas en el prototipo.** «P13 · Configuración» (`prototipo/js/admin-ops.jsx`, `AdminSettings`) tiene una tarjeta **«Notificaciones»** con cuatro interruptores. Aquí se construye sólo el primero, «Demoras en cocina», con el umbral que ya existe (10 minutos, no 25). «Inicio» (`admin-core.jsx`) enseña «Mesa 12 demorada en cocina», que lleva al pedido, como aquí al tocar el aviso. El permiso, el código y la comprobación del correo no están dibujados.

La tarjeta vive en **Ajustes → Avisos**, con la lista de teléfonos y, en cada uno, cuándo se conectó, **Mandar una de prueba** y **Quitar**.

**En un iPhone, la primera vez**
1. Ajustes → Avisos → **Conectar un iPhone**. El panel da la dirección de la página de avisos y su QR.
2. En Safari, esa página enseña los pasos: **Compartir** → **Agregar a Inicio** → **Abrir como app web** (si sale) → **Agregar**.
3. Abre «Carta Avisos» desde el ícono → **Activar** → **Permitir**. Sale un código como `K7QM-4TXR`, que vence en 10 minutos.
4. Lo escribe en el panel, que advierte: «Escríbelo sólo si tienes ese iPhone en la mano. Quien lo tenga verá los avisos de La Ceiba, y puede callarlos. Carta nunca te manda un código.»
5. Al iPhone llega «Prueba · 47 · La Ceiba». Escribe 47 en el panel. **Activado.** Si no llega en 30 segundos, el panel ofrece mandar otra.

Todo se puede hacer en el mismo iPhone, con el panel abierto en Safari. Si lo abre otro día, el ícono dice «Conectado» y no ofrece activar.

**En un Android, la primera vez.** Ajustes → Avisos → **Activar en este teléfono** → **Permitir**. Llega la de prueba y la tarjeta dice «Activado».

**Al tocar un aviso.** En Android se abre Pedidos. En iPhone, «Carta Avisos» enseña el mismo aviso, a qué hora llegó y cómo seguir: «Llama al restaurante. Para ver las mesas, abre tu panel», con un botón. Esa página no tiene acceso al panel.

**Si dice que no,** o el navegador no puede: «Este teléfono no te va a avisar», por dónde le avisaremos entonces, y cómo cambiarlo en los ajustes del teléfono. No se insiste. En una computadora o una tablet la tarjeta sólo ofrece conectar un teléfono.

**El correo,** debajo de su campo en Ajustes:

| Estado | Qué dice |
|---|---|
| Es el de su cuenta | «Comprobado. Es el correo con el que entras.» |
| Es otro, escrito antes de este cambio | «Falta comprobarlo. Por ahí no llega nada.» · **Mandar el correo** |
| Esperando el botón | «Te mandamos un correo. Ábrelo y toca "Sí, avísenme aquí". Mientras, por ahí no llega nada.» · **Mandar otra vez** |
| Comprobado | «Comprobado.» |
| Alguien dijo que no es suyo | «Quien recibe en ese correo dijo que no es para él. Escribe otro.» |
| Vacío | «Sin correo no hay respaldo si tu teléfono está apagado.» |
| Hoy ya no caben más | «Hoy ya no podemos mandar otro. Con el correo con el que entras no hace falta.» |
| Pide comprobarlo desde una cuenta sin correo verificado | «Para comprobar otro correo, entra con Google o con el enlace que te mandamos por correo.» |

En el alta, debajo del campo: «Si no es el correo con el que entras, te mandamos uno para confirmarlo.»

**Sin teléfono ni correo comprobado,** Pedidos enseña siempre: «Nadie va a recibir avisos de este restaurante», con un botón a Ajustes. Desde B31 (§15), si algún aparato del personal sí puede recibir, dice en su lugar: «Como dueño no te llegan avisos: de una comanda olvidada sólo se avisa al personal en turno.»

---

## 3. Criterios de aceptación

**El correo comprobado (B22)**

- **AC-45.1** — CUANDO el dueño guarde un correo que no es el de su cuenta, EL sistema DEBERÁ mandar ahí un solo mensaje con un botón, y ningún aviso hasta que alguien lo confirme.
- **AC-45.2** — MIENTRAS el correo del restaurante sea el de la cuenta de un dueño activo, ya verificado por quien da el acceso, EL sistema DEBERÁ darlo por comprobado sin mandar nada, también si se escribió antes de este cambio.
- **AC-45.3** — CUANDO alguien abra el enlace, LA página DEBERÁ decir qué restaurante quiere avisar ahí, y comprobar el correo sólo al tocar el botón.
- **AC-45.4** — CUANDO quien recibe el enlace diga que no es para él, aunque haya vencido, EL sistema DEBERÁ dejar de escribirle por ese restaurante durante 90 días y decírselo al dueño. NO DEBERÁ quitar la comprobación de otro correo ni la de otro restaurante.
- **AC-45.5** — SI el correo cambia, sale otro mensaje o el enlace cumple 24 horas, ENTONCES ese enlace DEBERÁ dejar de servir para comprobar.
- **AC-45.6** — EL sistema DEBERÁ dejar que sólo el dueño cambie el correo del restaurante o pida comprobarlo.
- **AC-45.7** — SI se piden más comprobaciones de las que caben, ENTONCES EL sistema DEBERÁ negarse sin mandar nada y decir cuándo se puede otra vez.

**Activar**

- **AC-45.8** — CUANDO el dueño toque «Activar» en su Android, EL panel DEBERÁ pedir el permiso, nunca antes, y decir «Activado» sólo cuando ese teléfono confirme una de prueba.
- **AC-45.9** — CUANDO se active la página de avisos en un iPhone, EL sistema DEBERÁ enseñar un código de un solo uso que vence en 10 minutos; antes de instalarla, LA página DEBERÁ enseñar cómo.
- **AC-45.10** — CUANDO el dueño escriba en su panel ese código y el número que llegó al iPhone, EL sistema DEBERÁ conectarlo. Sin los dos NO DEBERÁ recibir ningún aviso de comandas, y conectado NO DEBERÁ dar acceso al panel.
- **AC-45.11** — SI la persona niega el permiso o el aparato no puede avisar, ENTONCES EL panel DEBERÁ decir por dónde se le avisará, sin volver a preguntar solo.

**Avisar**

- **AC-45.12** — CUANDO una comanda pase de 25 minutos sin atender (10 en el caso de AC-45.33), EL sistema DEBERÁ notificar, en la revisión siguiente, a los teléfonos de los dueños de ese restaurante, y sólo a ellos.
- **AC-45.13** — LA notificación DEBERÁ decir sólo el restaurante, cuántas comandas siguen sin atender, y la mesa y la hora de la más antigua.
- **AC-45.14** — MIENTRAS la comanda siga sin atender y ningún teléfono la haya confirmado, EL sistema DEBERÁ repetir la notificación en cada revisión, hasta 6 horas, también si el correo ya salió o no puede salir.
- **AC-45.15** — SI en la revisión siguiente ningún teléfono del dueño la confirmó y el correo está encendido, ENTONCES EL sistema DEBERÁ avisar al correo comprobado, una vez por comanda.
- **AC-45.16** — SI no hay ningún teléfono del dueño, o el servicio los rechaza todos o pide esperar, y el correo está encendido, ENTONCES EL correo DEBERÁ salir en esa misma revisión.
- **AC-45.17** — CUANDO un teléfono del dueño confirme una notificación, EL sistema NO DEBERÁ avisarle más a él, por ninguna vía, de las comandas que contaba, y sólo de ésas.
- **AC-45.18** — MIENTRAS un restaurante no tenga un teléfono que reciba (el que confirmó la notificación de prueba y se conectó con la llave vigente) ni un correo comprobado al que se pueda escribir, Pedidos DEBERÁ decirlo; y CUANDO ahí se olvide una comanda, Carta DEBERÁ enterarse, una vez al día y sin datos del pedido.
- **AC-45.19** — CUANDO llegue una notificación del mismo restaurante, DEBERÁ sustituir a la anterior y volver a sonar; una de prueba NO DEBERÁ quitar una de verdad.
- **AC-45.20** — CUANDO se toque la notificación, DEBERÁ abrirse Pedidos de ese restaurante en Android, y en iPhone la página con ese aviso, su hora y cómo seguir.

**Dejar de avisar**

- **AC-45.21** — CUANDO el dueño salga del panel en su Android, entre ahí otra cuenta o se quite un teléfono desde otro aparato, ESE teléfono DEBERÁ dejar de recibir, también si en ese momento no había red.
- **AC-45.22** — MIENTRAS la persona no sea dueña activa de un restaurante activo, EL sistema NO DEBERÁ notificarle nada de él.
- **AC-45.23** — CUANDO se conecte o se quite un teléfono, o el correo cambie o lo rechacen, EL sistema DEBERÁ avisarlo: si se conecta, a los otros teléfonos y al correo comprobado; si se quita, a ése; si fue el correo, a todos los teléfonos. Ese aviso DEBERÁ esperar un día a que el teléfono tenga red. SI ya se gastaron los correos de comprobación del día, ENTONCES el teléfono DEBERÁ conectarse igual, sin ese correo. Ajustes DEBERÁ decir cuándo se conectó cada uno.
- **AC-45.24** — CUANDO se abra el panel en un Android que ya no recibe, o «Carta Avisos» en un iPhone, DEBERÁ decirlo y ofrecer activarlo, sin activarlo solo. MIENTRAS reciba, NO DEBERÁ ofrecerlo. SI no se pudo preguntar, ENTONCES NO DEBERÁ cambiar nada.

**Protegerse**

- **AC-45.25** — EL sistema DEBERÁ enviar sólo a los servicios de avisos de los navegadores conocidos, y rechazar cualquier otra dirección al activar y al enviar.
- **AC-45.26** — SI el servicio rechaza el envío de un teléfono, ENTONCES los demás teléfonos y restaurantes DEBERÁN seguir recibiendo, y ése NO DEBERÁ borrarse salvo que el servicio diga que ya no existe.
- **AC-45.27** — LA dirección de un teléfono y un correo NO DEBERÁN aparecer en registros, reportes de error, métricas ni respuestas a otra persona.
- **AC-45.28** — EL panel y la página de avisos DEBERÁN llegar siempre de la red.
- **AC-45.29** — SI cambia la llave de Carta, o se vuelve a una versión anterior que ya compruebe los correos, ENTONCES los avisos DEBERÁN seguir por correo, y el panel ofrecer activar otra vez cuando se avance.

---

## 4. Escenarios

La Ceiba, sábado. Doña Lupe es la dueña y entra con `lupe@…`. Ernesto es el gerente. Las revisiones caen a las 21:15, 21:20, 21:25.

- **AC-45.1** · Dado que escribió `hola@laceiba…` · Cuando guarda · Entonces ahí llega un mensaje, y la comanda olvidada de la mesa 7 no le manda nada.
- **AC-45.2** · Dado que La Ceiba tenía `lupe@…` desde octubre · Cuando abre el panel · Entonces dice «Comprobado» sin que toque nada. Si deja de ser dueña, deja de estarlo.
- **AC-45.3** · Dado un programa de correo que abre solo los enlaces · Cuando lo abre · Entonces sigue sin comprobar; al tocar «Sí, avísenme aquí», queda comprobado.
- **AC-45.4** · Dado que el lunes escribió `hola@lacieba…` por error, lo corrigió y comprobó el bueno · Cuando el jueves el desconocido toca «No es para mí» · Entonces a él no se le escribe más y `hola@laceiba…` sigue comprobado.
- **AC-45.5** · Dado un enlace para `hola@…` · Cuando ella cambia a `caja@…` y alguien toca el primero · Entonces dice «Este enlace ya no sirve», y ninguno queda comprobado.
- **AC-45.6** · Dado Ernesto en Ajustes · Cuando intenta cambiar el correo · Entonces no puede, y sigue el de antes.
- **AC-45.7** · Dado que ya pidió tres · Cuando pide otra · Entonces lee a qué hora puede, y no sale nada.
- **AC-45.8** · Dado su Android en Ajustes · Cuando la página carga · Entonces no pregunta nada; al tocar «Activar» sí. Si en 30 segundos no llega la de prueba, dice «No nos llegó la confirmación. Prueba otra vez».
- **AC-45.9** · Dado su iPhone en Safari · Cuando abre la página de avisos · Entonces ve los pasos para instalarla y ningún botón que no sirva; desde el ícono, al activar, ve el código.
- **AC-45.10** · Dado un código escrito en el panel · Cuando el número no coincide, o pasan 10 minutos · Entonces ese iPhone no recibe nada. Con el número bueno, recibe, y abrir en él la dirección de Pedidos sigue pidiendo entrar.
- **AC-45.11** · Dado que tocó «No permitir» · Cuando vuelve al día siguiente · Entonces lee que le escribimos a `lupe@…` y cómo cambiarlo.
- **AC-45.12** · Dada la comanda de las 21:04 · Cuando la revisión de las 21:15 la ve sin atender · Entonces suena el teléfono de Doña Lupe, y no el de Ernesto ni el de otro dueño.
- **AC-45.13** · Dado que Ana pidió «sin nuez, soy alérgica» · Cuando sale el aviso · Entonces no dice Ana, ni el platillo, ni la nota.
- **AC-45.14** · Dado su teléfono sin red y el correo ya enviado a las 21:20 · Cuando el teléfono vuelve a las 21:27 · Entonces suena. Lo mismo si ese correo rebotó o el servicio de correo está caído.
- **AC-45.15** · Dado su teléfono apagado · Cuando llegan las revisiones de las 21:20 y las 21:25 · Entonces a las 21:20 sale un correo por la mesa 7, y a las 21:25 ninguno.
- **AC-45.16** · Dado que no ha activado ningún teléfono · Cuando llega la de las 21:15 · Entonces el correo sale a esa hora.
- **AC-45.17** · Dado que su teléfono confirmó a las 21:15 · Cuando llegan las siguientes · Entonces no sale nada por la mesa 7. Si sólo confirmó el aviso de su otro restaurante, el de La Ceiba sigue.
- **AC-45.18** · Dado que no activó nada y su correo no está comprobado, o que Calvin quitó la llave y sólo tenía teléfono · Cuando abre Pedidos · Entonces lee «Nadie va a recibir avisos de este restaurante». Si ese día se olvidan tres comandas, a Carta le llega un solo evento, con el id del restaurante.
- **AC-45.19** · Dado el aviso de las 21:15 sin tocar · Cuando manda una de prueba desde la computadora · Entonces ve los dos.
- **AC-45.20** · Dado que tiene dos restaurantes y el panel abierto en el otro, en Android · Cuando toca el aviso · Entonces esa ventana pasa a Pedidos de La Ceiba. En iPhone lee el que tocó, «mesa 7, desde las 21:04», y cómo abrir su panel.
- **AC-45.21** · Dado que Ernesto entra con su cuenta en el Android de Doña Lupe · Cuando se olvida una comanda · Entonces ese teléfono no suena.
- **AC-45.22** · Dado que dio de baja La Ceiba · Cuando pasa el tiempo · Entonces no recibe nada; si la vuelve a abrir, recibe otra vez sin tocar nada.
- **AC-45.23** · Dado que alguien usa el panel que dejó abierto en la oficina · Cuando quita su teléfono y cambia el correo · Entonces a ese teléfono le llega que ya no recibe avisos, aunque ella estuviera diez minutos en el metro. Si en vez de eso conecta otro iPhone, a ella le llega también por correo. Al cuarto que conecte en 24 horas ya no sale correo: queda conectado, su fecha se ve en Ajustes y las alertas de los demás restaurantes siguen saliendo. Y si cambia el correo una y otra vez para que ella deje de hacerle caso, el décimo aviso en una hora [supuesto] dice: «Cambió muchas veces. En la próxima hora no te avisaremos de otros cambios: revísalo en tu panel.» El undécimo ya no suena, y el correo cambia igual. Los diez son de esa persona en ese restaurante: gastarlos ahí no calla los cambios de otro.
- **AC-45.24** · Dado que Chrome le retiró el permiso · Cuando abre el panel · Entonces lee «Este teléfono ya no recibe avisos» y el botón **Activar**. Con el servidor caído, no cambia nada. En su iPhone, que sí recibe, «Carta Avisos» dice «Conectado».
- **AC-45.25** · Dado alguien que manda a mano una dirección de la red interna de Carta · Cuando activa · Entonces se rechaza y Carta no llama a ningún lado.
- **AC-45.26** · Dado que una versión de Carta arma mal los envíos toda la tarde · Cuando se corrige · Entonces los teléfonos vuelven a sonar en la revisión siguiente, sin activarlos otra vez; mientras, salió el correo.
- **AC-45.27** · Dado un envío que falla y otro que sale bien · Cuando se leen el registro y Sentry · Entonces no está la dirección ni el correo.
- **AC-45.28** · Dado que se publica una versión nueva · Cuando recarga el panel o la página de avisos · Entonces ve la nueva a la primera.
- **AC-45.29** · Dado que Calvin hizo Rollback y después avanzó · Cuando se olvida una comanda · Entonces sale el correo, y al abrir el panel lee que ese teléfono ya no recibe.

---

## 5. Quién podría abusar

| Quién | Qué intenta | Qué pasa |
|---|---|---|
| **Alguien en la calle** | Hacer sonar el teléfono de Doña Lupe | No puede: para pedir hay que entrar a la mesa con la llave (Spec 004) |
| **Un bromista sentado** | Pedir y pedir | Un aviso por revisión como mucho, y sólo si nadie atiende. Es lo que ella quiere saber |
| **Quien se haga pasar por Carta** | Que el dueño escriba el código de otro iPhone | Necesita que escriba también el número, con una pregunta que lo advierte. Si lo logra, lee mesas y horas y puede callar avisos; no entra al panel. A los otros teléfonos del dueño y a su correo les llega «Se conectó otro teléfono» |
| **Quien pida códigos sin parar** | Que nadie más pueda conectar un iPhone | 3 pendientes por red, 20 por cada bloque de redes (`/48`) de IPv6 y 1,000 en total [supuestos], que vencen en 10 minutos. No llaman a nadie. Llenos los 1,000, todavía entra uno por bloque que no tenga ninguno, hasta otros 1,000 [supuesto]: para dejar fuera a los demás harían falta mil bloques distintos a la vez. En una red móvil un bloque puede ser de varios clientes, que entonces cuentan juntos (§10). Lo ya conectado sigue |
| **Quien quiere molestar a un tercero** | Poner su correo en restaurantes falsos | Le llegan 6 mensajes en 24 horas como mucho, y cuando le dice «No es para mí» a tres cuentas distintas, ninguno más. En el nombre que ve van tachados los enlaces y los teléfonos. **Lo que queda:** con tres cuentas falsas, si esa persona toca «No es para mí» en las tres, su propio restaurante no puede comprobar **ese** correo en 90 días. Su salida es el correo con el que entra |
| **Cuentas falsas** | Gastar las comprobaciones del día, o conectar y quitar un teléfono sin parar | Las dos cosas gastan del mismo tope: 3 por cuenta y 15 entre todos. Una cuenta sin correo verificado no manda nada, y con tres direcciones que Resend no acepta se queda sin pedir 24 horas. Con 5 cuentas lo agotan, y no gasta del tope de las alertas. Deja sin comprobar, ese día, a quien use **otro** correo; el de la cuenta sigue sirviendo. Riesgo aceptado |
| **Dos cuentas falsas** | Dejar comandas sin atender en 4 restaurantes, para gastar los correos de alerta | Ya se puede hoy: 24 por restaurante y 80 entre todos (T-4.29). Pasados los 80, a los demás les sale sólo el primer correo de cada 24 horas. Desde esta spec sus teléfonos siguen sonando |
| **Quien recibió un correo por error** | Quitarle el suyo a La Ceiba | Sólo rechaza el que le llegó a él |
| **Quien usa el panel que alguien dejó abierto** | Callar las dos vías, o conectar su propio teléfono | Puede, pero le llega a los teléfonos, y si conectó otro, también al correo. Cambiar el correo sin parar los hace sonar 10 veces por hora, persona y restaurante como mucho [supuesto], y la décima dice que ya no se va a avisar; el correo cambia igual. Un gerente, con su cuenta, no puede |
| **Un dueño con malas ideas** | Que Carta llame a una dirección interna | Lista cerrada de tres servicios, al guardar y al enviar |
| **Quien quiera callar a Carta** | Confirmar avisos ajenos | El acuse va firmado y cifrado, y dice de qué teléfono, restaurante y revisión es |

**Un sábado lleno, sin ningún ataque.** La Ceiba deja comandas sin atender de 20:00 a 24:00: 48 notificaciones como mucho, que en la pantalla son una que se actualiza.

**Lo que no se cubre:** un teléfono en silencio, o uno viejo en un cajón, confirma y calla a los demás. Y un correo comprobado con el botón sigue recibiendo aunque esa persona deje el restaurante, hasta que se cambie en Ajustes.

---
## 6. Los pasos de Calvin

La maestra te avisa cuándo toca cada parte y con qué dirección del panel. Si algo no se parece a lo escrito, para y dilo. Nunca mandes una captura donde se lea una llave.

**A. El correo con botón, en staging (T-4.58)**
1. Panel de staging → **Ajustes**. Debajo del **Correo** dice «Comprobado» si es con el que entras. Si es otro, dice «Falta comprobarlo»: escribe el tuyo → **Guardar cambios**.
2. Cámbialo por otro correo tuyo → **Guardar cambios**.
3. Abre ese correo y toca **Sí, avísenme aquí**. La página dice «Listo». Si en 5 minutos no llega, mira en spam y toca **Mandar otra vez**.
4. Recarga Ajustes: «Comprobado». Deja otra vez tu correo de siempre, que se comprueba solo, y escribe «A listo».

**B. La llave de avisos en staging (después de T-4.59)**
1. En Windows, abre **PowerShell**, pega esta línea y pulsa Enter:
   ```powershell
   $b = New-Object byte[] 32; [System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b); [Convert]::ToBase64String($b)
   ```
2. Contesta con una línea de 44 caracteres que termina en `=`. **Ésa** es la llave: cópiala entera, con el `=`, y guárdala en tu gestor de contraseñas como «Carta AVISOS_LLAVE staging».
3. [railway.com](https://railway.com) → tu proyecto. Comprueba que arriba diga **staging** → **api** → **Variables** → **New Variable**. Nombre: `AVISOS_LLAVE`. Valor: la línea entera. **Add**.
4. En esa variable, **⋮ → Seal**. La franja de arriba debe hablar sólo de `api`; si aparece algo más, para y avisa. **Deploy**.
5. En **Deployments**, espera a que el de más arriba, con la hora de ahora, diga **Active**. Cierra PowerShell, copia cualquier otra cosa y escribe «B listo».
   - **Si sale en rojo**, sigue corriendo lo de antes. Lo más probable es que la llave quedara incompleta: **⋮ → Edit**, pégala otra vez y **Deploy**. Si vuelve a salir en rojo, escribe «B rojo».

**C. Los teléfonos, en staging (T-4.60)**

Quita el modo silencio y «No molestar». Ten abierto el panel en tu computadora, en **Ajustes → Avisos** (los del panel, no los del teléfono).

| | Haz esto | Debe pasar |
|---|---|---|
| **1 · iPhone** | En la computadora toca **Conectar un iPhone**: sale un QR. Léelo con la cámara y ábrelo en Safari → **Compartir** → **Agregar a Inicio** → **Agregar**. Si ves **Abrir como app web**, déjalo encendido | Queda el ícono «Carta Avisos» |
| **2 · iPhone** | Ábrelo desde el ícono → **Activar** → **Permitir**. Sale un código de 8: escríbelo en la computadora. En unos segundos llega al iPhone una notificación con un número de 2 cifras: escríbelo también | La computadora dice «Activado» |
| **3 · iPhone** | Bloquéalo. En la computadora, **Mandar una de prueba** | Suena en menos de un minuto. Dime si se lee bloqueado o sólo cuando reconoce tu cara |
| **4 · iPhone** | Tócala | Se abre «Carta Avisos» y dice «Conectado». El botón **Abrir mi panel** sale con un aviso de comandas, no con el de prueba, hasta T-4.126 |
| **5 · Android** | Abre el panel en Chrome, entra con tu cuenta → Ajustes → Avisos → **Activar en este teléfono** → **Permitir**. Cierra Chrome (deslízalo fuera de las apps recientes), bloquéalo y **déjalo quieto 30 minutos**. Manda la de prueba | Suena en menos de 4 minutos; después de eso ya no llega |
| **6 · Android** | Toca **Salir** en el panel. En la computadora, recarga | Ese teléfono ya no está en la lista |

Sin Android puedes seguir, pero hay que probarlo antes del piloto. Escribe «C», los números que fallaron y los que no pudiste hacer. Si falla el 1, el 2, el 3 o el 5, la maestra lo revisa antes de seguir y repites ése.

**D. El aviso de verdad, en staging (T-4.61).** Reserva una hora.

Basta el iPhone: Safari hace de comensal y «Carta Avisos» recibe. En la computadora, ten abierto **Pedidos** y que no quede ninguna comanda sin atender.
1. En Ajustes → Avisos, toca **Quitar** en los demás teléfonos. El correo debe decir «Comprobado».
2. En **Mesas** → **Descargar QR (PDF)**, abre el PDF y lee una mesa con el iPhone. En la computadora: Pedidos → esa mesa → **Dar entrada**, y escribe las seis cifras en el iPhone. Pide algo, confirma y bloquea el teléfono. **De 10 a 16 minutos después, suena.** No toques **Atender** todavía: espera 7 minutos más y mira que no haya llegado ningún correo.
3. Toca **Atender**. Pide otra vez desde el iPhone, comprueba que salga en Pedidos y ponlo en **modo avión**, con el Wi-Fi apagado. **De 15 a 22 minutos después llega un correo**; míralo en la computadora.
4. Quita el modo avión. **En 6 minutos como mucho, suena.**
5. Toca **Atender** y escribe «D listo».

**E. Producción**
1. **El correo está apagado (B31) y aquí no se toca.** Si un día se enciende: primero la versión que lleva T-4.58 y, ya **Active**, la llave de Resend. Al revés, Carta escribiría a correos sin comprobar.
2. **La llave, la víspera de la versión de los teléfonos.** Con los restaurantes cerrados, repite **B** con una llave **distinta**, «Carta AVISOS_LLAVE producción», y arriba **produccion**. Saldrá **Active** aunque esté mal: la versión que tienes ahí todavía no la usa.
3. Aprueba la versión como siempre. **Si sale en rojo**, sigue corriendo la de antes: escribe «E rojo» y la maestra te dice si es la llave.
4. Con el primer dueño a tu lado, y **con su cuenta**, conecta su teléfono: los pasos 1, 2 y 3 de la C si es iPhone, el 5 si es Android. Escribe «E listo».

**F. Si hay que apagarlo**
Railway → comprueba el ambiente arriba → **api** → **Variables** → en la que dice `AVISOS_LLAVE`, **⋮ → Delete** → **Deploy**. Quedó apagado si en Ajustes → Avisos ya no aparece el botón de activar. Los avisos vuelven al correo; **quien no lo tenga comprobado se queda sin ninguno**, y su panel se lo dice. Guarda la llave: con **la misma**, nadie tiene que activar otra vez.

---

## 7. Preguntas que Calvin contestó

- **[ACLARAR-1] ¿Lo construimos así antes del piloto, o por ahora sólo el correo con botón?** *Escenario:* el primer sábado del piloto se olvida la mesa 7. Con **(a)**, el teléfono de su dueño suena entre 10 y 15 minutos después; con **(b)**, a esa hora le llega un correo. La primera tarea es la misma en las dos. **Contestó (a) el 23 de diciembre de 2026 (B25).**

---

## 8. Fuera de alcance

- Avisar al dueño en computadoras o tabletas (ADR-025, «La extensión»). Al comensal, nunca. (Al personal, sí: §15.)
- **Una mesa sin movimiento** (AC-30.13 y AC-30.14 de la Spec 001). La respuesta de Calvin a A21 fue sobre la pantalla abierta; fuera del panel sería otra pregunta para él.
- Otros motivos (reseñas, propinas, resumen diario, llamadas de mesa), y elegir horario, sonido o umbral.
- Avisar a gerentes. Dueño es sólo el propietario (R2).
- Un enlace para darse de baja en cada correo de aviso. Lo contesta el abogado (P7).
- Leer los rebotes de correo. Se miran a mano en Resend.

---

## 9. Tareas propuestas

En este orden. **Los briefs vigentes son los de 04 §8**, que añaden a T-4.58 el tope de alertas por cuenta; éstos quedan como se aprobaron.

### T-4.58 — El correo comprobado con un botón (B22)
**Depende de:** nada. Comparte Ajustes con T-4.55 y el correo del token con T-4.47: una después de la otra, y la segunda se adapta · **Carriles:** A, B, C y D · **Modelo:** Opus `xhigh` (decisión 10: migración y credenciales) · **Cuándo:** antes de poner la llave de Resend en producción
**Criterios:** AC-45.1 a AC-45.7, AC-45.27 (el correo)

**Entregable:**
1. Migración sólo de expansión: en `restaurante`, la huella del correo comprobado y, si se comprobó solo, de qué cuenta; y `comprobacion_correo` (las dos huellas, restaurante, cuenta, hora, qué correo fue, rechazo), en `SIN_CANDADO` y con su purga en `TrabajoPeriodico`.
2. `IdentidadFirebase` entrega el correo sólo con `email_verified` igual a `true`. No se guarda ni se registra.
3. `app/services/correo_comprobado.py`, con las reglas del ADR-025 §7. Comprobar y rechazar toman el restaurante `FOR NO KEY UPDATE` (T-4.49) y vuelven a leer su correo. Contar y anotar un envío van bajo un candado único.
4. `email` en el `PATCH` del restaurante y pedir la comprobación, sólo el dueño, como `variante_entrada`. A un gerente, Ajustes se lo enseña sin poder cambiarlo.
5. Las rutas del panel y las del enlace, sin sesión, con el pase en el cuerpo. Entran en `SIN_ID` de `test_aislamiento.py`.
6. La página del enlace, que borra el pase de la barra antes de pintar, y los textos de §2. El correo usa `_nombre_citado` y el `slug`. El enlace se arma con la dirección del panel que haya.
7. `alertas.leer_destino` entrega el correo sólo si está comprobado. La semilla deja comprobado el de La Ceiba. Si T-4.47 ya está, su correo al restaurante lo pide también.
8. `docs/legal/`: el correo comprobado, en el inventario y en el aviso.

**Verificar:** `uv run pytest tests/unit/test_correo_comprobado.py tests/integration/test_correo_comprobado.py tests/integration/test_aislamiento.py`; vitest de Ajustes y de la página; la puerta completa. **Una prueba con dos correos:** el rechazado y el bueno. Mutaciones en rojo: que el rechazo de uno quite el otro; comprobar al abrir; aceptar `email_verified` ausente; aceptar un enlace que no es el último; que un enlace vencido no deje rechazar; dejar que un gerente cambie el correo; que siga comprobado al perder el rol; contar sin el candado (diez peticiones a la vez).
**Marcha atrás:** primero quita `RESEND_API_KEY`, después Rollback. La versión anterior no conoce los correos sin comprobar ni los rechazos, y les escribiría. Por eso sale **en una versión propia**, antes que las otras tres: así un Rollback de aquéllas nunca pasa de ésta.

### T-4.59 — El servidor de avisos: teléfonos, código, cifrado y una de prueba
**Depende de:** T-4.39 (la dirección del panel) y T-4.58 (su migración va antes) · **Carriles:** A, B, I (`app/core/`) · **Modelo:** Opus `xhigh` (decisión 10: cifrado, SSRF y migración) · **Cuándo:** después de la mudanza del panel, antes del piloto
**Criterios:** AC-45.8 a AC-45.10, AC-45.21, AC-45.23 a AC-45.25, AC-45.27 (el servidor de cada uno)

**Entregable:**
1. Migración: `suscripcion_aviso`, también para la que espera su código (sin persona todavía, con la huella del código y su vencimiento), en `SIN_CANDADO` y con purga.
2. `app/core/webpush.py`: cifrado, firma y envío, sin saber de dueños ni de comandas. Urgencia, vida, `Topic`, llave efímera y sal por mensaje, una firma por servicio.
3. `Settings.AVISOS_LLAVE` (`SecretStr`), opcional. Con una llave que no sirve, no arranca y dice por qué sin enseñarla. En `.env.example`, `scripts/railway.py` (secreta) y el compose de `deploy/vps/`.
4. `app/services/telefonos_dueno.py`: activar, pedir código, escribir código y número (3 intentos), preguntar si sigue conectado (también sin sesión, sólo con la propia dirección y con un sí o un no), listar, quitar, mandar una de prueba (20 por hora y persona [supuesto]) y los avisos de AC-45.23. Cinco teléfonos, contados con la persona bloqueada `FOR NO KEY UPDATE`; el sexto se rechaza. Una de prueba no confirma comandas. Los avisos sobre la cuenta viven un día y llevan etiqueta propia. El correo «Se conectó otro teléfono» se cuenta en `comprobacion_correo`, bajo el mismo candado (T-4.58), y no deja sin servir un enlace pendiente.
5. Las rutas de `/admin/avisos`. Pedir código, «¿sigo conectado?» y el acuse no llevan sesión y cuentan en el límite por IP; el acuse contesta siempre lo mismo.
6. **La dirección, fuera de todo registro:** `httpx` y `httpcore` a `WARNING` en `app/core/registro.py`; `limpiar_evento` tacha los tres destinos; los errores, como `ErrorCorreo`.

**Verificar:** `uv run pytest tests/unit/test_webpush.py tests/integration/test_avisos_dueno.py tests/integration/test_aislamiento.py`, con el ejemplo del RFC 8291 armado de mitades, un servicio falso que contesta 201, 302, 403, 404, 410, 429, 500 y nada, y una captura del log de un envío que sale bien. Mutaciones en rojo: sufijo sin el punto (`malopush.apple.com`); seguir redirecciones; enviar a uno sin dueño; contar un teléfono sin el número; aceptar el acuse de uno quitado; contestar distinto a un acuse falso; quitar la urgencia; que un aviso sobre la cuenta viva 4 minutos; conectar y quitar en bucle sin tope de correos; que el tope impida conectar; que ese correo invalide un enlace pendiente; borrar con un 404 de Apple.
**Marcha atrás:** quitar `AVISOS_LLAVE`, o Rollback. La tabla se queda y nadie la lee.

### T-4.60 — El panel y la página de avisos: activar, conectar y probar en teléfonos
**Depende de:** T-4.59, y T-4.40 a T-4.43 en `master` (Trusted Types nace en T-4.42) · **Carriles:** C, I (`app/core/`, `frontend/scripts/`) · **Modelo:** Sonnet `high`; el worker, el código y la limpieza los relee la lente de seguridad en Opus · **Cuándo:** después de T-4.59
**Criterios:** AC-45.8 a AC-45.11, AC-45.18 (Pedidos), AC-45.19 a AC-45.21, AC-45.24, AC-45.28, AC-45.29

**Entregable:**
1. `avisos.html`, su worker y su manifiesto, en `/admin/avisos/` y sólo en la dirección del panel: en la tabla de reparto, `no-cache` y en `comprobar_cabeceras.py`. La página no carga Firebase; `presupuesto.mjs` lo exige. El worker lee el aviso en sus dos formas y siempre enseña algo.
2. `liberarServiceWorker` por alcance: deja el de avisos y quita los demás, también al recuperarse de un trozo que falta. La política `carta-avisos`.
3. Ajustes → Avisos (§2), y el aviso fijo de Pedidos. «Salir» quita primero la suscripción. La marca local recuerda qué cuenta activó.
4. Tocar el aviso (ADR-025 §3): el panel abre Pedidos sólo si el restaurante está en la lista de la persona. Nada en el panel espera a `serviceWorker.ready`: ahí no se cumple.
5. `verificar-panel.mjs`: activar, conectar con código y número, enseñar, sustituir, tocar, quitar, entrar con otra cuenta, la marcha atrás y que nada sale de una caché. **Con `channel: 'chromium'`**: el Chromium reducido de Playwright niega siempre las notificaciones.

**Verificar:** `npm --prefix frontend test && npm --prefix frontend run build && node frontend/scripts/presupuesto.mjs && node frontend/scripts/verificar-panel.mjs`. Mutaciones en rojo: un `fetch` en el worker; limpiar todos los registros; pedir permiso al cargar; dejar la suscripción al entrar otra cuenta; dar por perdido el teléfono con un 503; la misma etiqueta en la de prueba.
**Después:** los pasos B y C de §6.
**Marcha atrás:** Rollback (ADR-025 §8).

### T-4.61 — Las comandas sin atender, por notificación y por correo
**Depende de:** T-4.58, T-4.59 y los pasos C de T-4.60 · **Carriles:** A, D · **Modelo:** Opus `xhigh` (decisión 10: concurrencia y plazos) · **Cuándo:** antes del piloto
**Criterios:** AC-45.12 a AC-45.18, AC-45.22, AC-45.26, AC-45.29

**Entregable:**
1. Migración: `aviso_comanda` (la comanda y su restaurante con la llave compuesta de INV-10, cuándo se vio, cuándo salió el correo y cuándo se confirmó), en `SIN_CANDADO` y con purga a las 48 horas.
2. `Vigilante`: la regla de ADR-025 §5, decidida con esa tabla. Del correo de T-4.29 quedan en memoria la repetición con la misma clave, los topes, el reparto y la pausa. **La pausa o el corte de Resend no termina la revisión:** sólo los correos.
3. El acuse firmado marca las comandas de su restaurante vistas hasta la hora de su revisión, si el teléfono sigue conectado y su persona sigue siendo dueña. Que se vieron se anota, todas, antes de enviar.
4. Quién es dueño, qué restaurante está activo y qué sigue sin atender se leen justo antes de cada envío. Ninguna transacción abierta durante un envío. Las notificaciones salen de 8 en 8 por servicio [supuesto], con la mitad del tiempo de la ronda.
5. La clasificación de fallos, con un evento por servicio y qué contestó, una vez por hora (`PAUSA_DEL_EVENTO_S`) y con cuántos envíos fueron, `Retry-After` con tope de `PAUSA_MAXIMA_S`, y el evento de «sin ninguna vía».
6. El correo dice por qué llega: «Tu teléfono no confirmó la notificación» o «No tienes ningún teléfono conectado».
7. `/metrics`: enviadas, confirmadas y pasadas a correo, sin nombrar a nadie.
8. `deploy/railway/README.md` §L, 05 y `docs/legal/` (los tres servicios y lo que ven).

**Verificar:** `uv run pytest tests/unit/test_alertas.py tests/integration/test_alertas.py`, con reloj y servicios falsos: el acuse en el otro proceso, un proceso que muere en cada punto de la revisión, una persona con dos restaurantes, 70 comandas a la vez, un relevo a los pocos segundos, un correo aceptado que rebota, y **Resend en 401 con los teléfonos sonando**. Mutaciones en rojo: dar por avisado con un 201; que el correo aceptado calle la notificación; que el acuse valga para una comanda posterior o de otro restaurante; que una de prueba marque algo; repetir el correo; no releer el rol; que un 403 borre el teléfono o detenga a los demás.
**Después:** los pasos D de §6.
**Marcha atrás:** quitar `AVISOS_LLAVE`: en la revisión siguiente todo sale por correo, a quien lo tenga comprobado.

---

## 10. Datos por conseguir

| Dato | Cómo se consigue | Qué cambia |
|---|---|---|
| Si el iPhone conecta y suena bloqueado | Paso C, 2 y 3 | Si no, los avisos quedan para Android y el iPhone sigue por correo |
| Si se lee bloqueado o al reconocer la cara; si «Abrir mi panel» llega con la sesión | Paso C, 3 y 4 | Los textos de §2 |
| Si Android la enseña sin instalar, con Chrome cerrado y quieto media hora | Paso C, 5 | Los 4 minutos de vida, o sugerir instalar |
| Cuántas se confirman, en cuánto tiempo y cuántas veces llegan las dos | `/metrics`, dos semanas de piloto | Los 4 minutos y las redes del modelo |
| Si dos clientes de la misma compañía móvil comparten el `/48` de su IPv6 | Comparar la IPv6 de dos teléfonos con datos de la misma compañía (una página que la diga, sin wifi) | Los 20 por bloque: si lo comparten, el tope es de todos los de ahí |
| Si Resend acepta un correo que ya tiene en su lista de rebotados | Una dirección de prueba de Resend, en staging | Si lo acepta, conviene leer sus rebotes |
| Cuánto pesa la respuesta al acuse a través de Cloudflare | Staging | El costo, que ya es de centavos |

---

## 11. Lo que se comprobó

23 de diciembre de 2026, con guiones fuera del repositorio. Chromium 159 sin ventana, Python 3.12, `cryptography` 50.0.2, 4 procesadores de 2.3 GHz.

| Qué | Qué se vio |
|---|---|
| Cifrado a mano contra el ejemplo del RFC 8291 | Igual byte por byte. Otra librería descifra lo que produce |
| Cifrar · firmar | 0.09 ms · 0.04 ms (mediana de 2,000) |
| Un envío completo contra un servidor local con TLS | 3,170 bytes de salida; 5.9 a 8.1 ms de CPU, con el servidor de prueba incluido |
| Filas con sus índices | 613 bytes un teléfono, 126 una comanda |
| La página de avisos dentro del alcance del worker | La controla; el panel sigue sin controlador. La versión nueva sale a la primera recarga, sin cachés |
| Al tocar el aviso | La página, sin sesión, enseña el que se tocó, aunque después haya llegado otro. En el panel, un mensaje mueve la ventana; `navigate()` da error |
| Una de prueba con su propia etiqueta | No tapa la de verdad. Dos con la misma: queda la nueva |
| Worker de avisos junto a un `/sw.js` viejo | Conviven. Al quitar el viejo por alcance, sigue recibiendo |
| Trusted Types exigido | Sin la política el registro falla |
| Un aviso que no se entiende · el archivo del worker contesta 404 o HTML | Se enseña uno genérico · el instalado sigue funcionando |
| El log de `httpx` con la configuración del repositorio | Escribe la dirección completa del aparato: T-4.59 lo calla |
| Google, con una dirección inventada | 410 con firma válida; 401 sin ella |
| La regla de avisos, con un modelo de 278,329 comandas | ADR-025 §5 |

**No se probó:** un teléfono real, una entrega real por Google, Apple o Mozilla (aquí `subscribe()` no contestó), Safari ni Firefox. El aviso se entregó con la herramienta de pruebas de Chromium.

---

## 12. Fuentes

Leídas el 23 de diciembre de 2026.

- **iPhone:** [notificaciones web en iOS 16.4](https://webkit.org/blog/13878/web-push-for-web-apps-on-ios-and-ipados/) (app en la pantalla de inicio, permiso tras un toque, se ve en la pantalla bloqueada) · [formato declarativo](https://webkit.org/blog/16535/meet-declarative-web-push/) · [cómo se envía y qué contesta](https://developer.apple.com/documentation/usernotifications/sending-web-push-notifications-in-web-apps-and-browsers) · [datos separados de Safari](https://webkit.org/tracking-prevention/) · [Agregar a Inicio](https://support.apple.com/es-mx/guide/iphone/iphea86e5236/ios) · [Mostrar previsualizaciones](https://support.apple.com/guide/iphone/change-notification-settings-iph7c3d96bab/ios)
- **Android y Chrome:** [prioridad de los mensajes](https://firebase.google.com/docs/cloud-messaging/android/message-priority) · [preguntas frecuentes](https://web.dev/articles/push-notifications-faq) (Android despierta al navegador) · [sin proyecto de Firebase](https://developer.chrome.com/blog/web-push-interop-wins) · [Chrome retira permisos solo](https://blog.google/chromium/automatic-notification-permission) · [ocultar contenido al bloquear](https://support.google.com/android/answer/9079661)
- **Mozilla:** [errores de autopush](https://mozilla-services.github.io/autopush-rs/errors.html)
- **Estándares:** [Push API](https://www.w3.org/TR/push-api/) · [RFC 8030](https://www.rfc-editor.org/rfc/rfc8030) · [RFC 8291](https://www.rfc-editor.org/rfc/rfc8291) · [RFC 8292](https://www.rfc-editor.org/rfc/rfc8292.html) · [RFC 8628 §5.4](https://www.rfc-editor.org/rfc/rfc8628#section-5.4) (el engaño con códigos)
- **Correo y acceso:** [cuotas de Resend](https://resend.com/docs/knowledge-base/account-quotas-and-limits) · [precios](https://resend.com/pricing) · [qué trae el token de Firebase](https://firebase.google.com/docs/reference/admin/node/firebase-admin.auth.decodedidtoken)

---

## 13. Impacto en el plan

Aprobada el 23 de diciembre: las frases de la tabla del ADR-025 §1; 01 (US-45); 03 (tres tablas, dos columnas y sus purgas); 08 y `docs/legal/`; las cuatro tareas en 04 §8; los índices de specs y de ADR; B21 y B22. T-4.40 se construye como está aprobada: T-4.60 cambia después su limpieza.

---

## 14. Diez decisiones que tomamos sin preguntarte

Las aprobó Calvin al contestar B25. Si algo no te gusta al verlo, dilo.

1. **Con el teléfono bloqueado se leen el restaurante, la mesa y la hora.** Nada de los comensales. Quien vea el teléfono sabe que el restaurante va atrasado.
2. **Si un teléfono confirma, se acabó para esas comandas:** no sale el correo, no suenan los demás y no insiste, aunque sigan sin atender. En silencio también confirma. Si se atrasa otra mesa, avisa otra vez.
3. **Si ninguno confirma, insiste** cada 5 minutos, hasta 6 horas. Ejemplo: cierran a las 23:00 con una comanda sin atender y el teléfono apagado; si lo enciende a las 2:00, suena.
4. **Con el teléfono sin red, el correo llega 5 minutos después que hoy.** Pueden llegar los dos.
5. **Sólo teléfonos,** 5 por dueño como mucho. Una computadora o una tablet pueden ser las del local.
6. **El ícono del iPhone sólo enseña avisos.** No tiene la sesión del panel, que se abre aparte. A cambio, nadie entra a un panel engañando a su dueño con un código.
7. **Le avisa sólo al dueño**, en todos sus restaurantes. *(Cambió con B31, §15: antes que a él, al personal en turno, capitán incluido. Al gerente, no.)*
8. **El correo del restaurante lo cambia sólo el dueño.** Hoy también puede el gerente. Ajustes se lo dice.
9. **Un correo sin comprobar no recibe nada**, tampoco los de hoy. El de la cuenta se comprueba solo cuando el dueño abre el panel. Vale también para el correo que confirma que se dio de baja un restaurante (Spec 006).
10. **El correo trae otro botón, «No es para mí».** Si lo tocan, Carta no escribe ahí por ese restaurante en 90 días.

---

## 15. Enmienda del 25 de diciembre de 2026: primero al personal, y sin correo (B31)

**Lo que dijo Calvin:** una comanda olvidada «yo lo veo más que nada como un push notification a los… meseros, capitán, y en dado caso de que sea algo más grave o crítico, al dueño del restaurante, pero no un correo»; a la propuesta, «Haz el push» y «Resend fuera».

| Sábado, mesa 7, pidió a las 21:00 | A quién | Cómo |
|---|---|---|
| 21:00 | A quien tenga la app abierta | Suena una vez, como hoy |
| Entre 21:10 y 21:15 | Meseros y capitán con su sesión abierta | Notificación, aunque la app esté cerrada |
| Cada 5 minutos | A los aparatos que no la hayan enseñado | Otra vez |
| Entre 21:25 y 21:30 | Además, al dueño | Notificación (§2 a §5) |

Los 10 minutos ya estaban; los 25 salen del prototipo («Demoras en cocina», `admin-ops.jsx`, `AdminSettings`). Los cinco de diferencia son la revisión, que pasa cada 5 minutos.

**Quién está en turno:** quien entró con su PIN en ese aparato y no ha salido. La sesión dura 12 horas.

**La primera vez, en cada aparato.** Mesas → **Activar avisos** → **Permitir**. En iPhone, antes hay que poner la app del personal en la pantalla de inicio; al abrirla desde ahí, el aparato pide autorización otra vez, porque esa app no comparte nada con Safari ([supuesto] a partir de WebKit, §12: se comprueba en un iPhone).

### Criterios

- **AC-45.30** — CUANDO una comanda pase de 10 minutos sin atender, EL sistema DEBERÁ notificar, en la revisión siguiente, a cada aparato autorizado de ese restaurante que tenga los avisos activados y a una persona del personal con su sesión abierta, y a ninguno más.
- **AC-45.31** — MIENTRAS la comanda siga sin atender, EL sistema DEBERÁ repetirla en cada revisión en los aparatos del personal que no la hayan confirmado, hasta 6 horas. Uno que confirma NO DEBERÁ callar a los demás ni al dueño. Lo que confirmó calla a ese aparato mientras siga ahí la misma sesión: a quien entre después en él sí le suena.
- **AC-45.32** — CUANDO la persona salga, venza su sesión, le cambien el PIN o la den de baja, o el aparato se dé de baja o venza, ESE aparato DEBERÁ dejar de recibir. CUANDO alguien entre con su PIN en un aparato que ya tenía los avisos activados, DEBERÁ volver a recibir sin activarlos otra vez.
- **AC-45.33** — SI ningún aparato del personal puede recibir en ese momento, ENTONCES el aviso al dueño DEBERÁ salir a los 10 minutos y no a los 25.
- **AC-45.34** — CUANDO se toque la notificación, DEBERÁ abrirse en la app del personal la mesa de la comanda más antigua; SI la sesión ya terminó, la entrada con PIN.
- **AC-45.35** — LA app del personal DEBERÁ pedir el permiso sólo cuando alguien toque «Activar avisos», y decir si ese aparato recibe. A un comensal NUNCA se le DEBERÁ pedir, aunque use la misma dirección.
- **AC-45.36** — CUANDO alguien ponga la app del personal en su pantalla de inicio, el ícono DEBERÁ abrir la entrada del personal de ese restaurante. El de la carta DEBERÁ seguir abriendo la carta.
- **AC-45.37** — MIENTRAS el correo esté apagado, lo que Carta se avisaba a sí misma por correo cuando les pasa a varios restaurantes a la vez DEBERÁ llegarle por su reporte de errores, sin mesas ni nombres.
- **AC-45.38** — CUANDO alguien active los avisos en un Android, sea el dueño o su personal, EL sistema DEBERÁ decirle en dos renglones dónde poner su navegador en «Sin restricciones» de batería, qué pasa si no lo hace y que conectado al cargador el teléfono no se duerme. NO DEBERÁ detener la activación por eso, ni enseñarlo en un iPhone o en una computadora. (B50, 27 de diciembre de 2026.)

### Escenarios

- **AC-45.30** · Dado Marisol con su sesión abierta y Beto, que salió a las 18:00 · Cuando la revisión de las 21:12 ve la mesa 7 · Entonces suena el teléfono de Marisol y el de Beto no.
- **AC-45.31** · Dado que la tablet de la barra la enseñó y el teléfono de Marisol estaba sin red · Cuando llega la revisión siguiente · Entonces suena el de Marisol, y la tablet ya no.
- **AC-45.32** · Dado que el dueño da de baja a Beto con su sesión abierta · Cuando se olvida otra comanda · Entonces su teléfono no suena. Si Marisol entra con su PIN en esa tablet, a ella sí le suena.
- **AC-45.33** · Dado un restaurante donde el dueño es el único mesero y nadie más entró · Cuando la mesa 7 pasa de 10 minutos · Entonces le suena a él en esa revisión. Igual si Marisol está en turno y el servicio de avisos de su aparato lo rechaza o no contesta a tiempo, o si la revisión se quedó sin tiempo antes de llamarle. Si a Beto, también en turno, sí le sale, el dueño espera a los 25.
- **AC-45.34** · Dado el aviso de la mesa 7 · Cuando Marisol lo toca · Entonces ve la mesa 7. Si ya habían pasado sus 12 horas, ve dónde escribir su PIN.
- **AC-45.35** · Dado un comensal que recorre toda la carta y paga · Cuando se cuentan las veces que el navegador pidió permiso · Entonces son cero.
- **AC-45.36** · Dado el ícono puesto desde `/staff/la-ceiba` · Cuando se abre · Entonces sale la entrada del personal de La Ceiba; el puesto desde la carta abre la carta.
- **AC-45.37** · Dado el correo apagado y dos restaurantes con comandas olvidadas, la mitad de los que atienden · Cuando pasa la revisión · Entonces a Carta le llega un evento con cuántos son.
- **AC-45.38** · Dado que Marisol toca «Activar avisos» en su Android y Doña Lupe en su iPhone · Cuando las dos terminan · Entonces Marisol lee «Ajustes → Aplicaciones → Chrome → Batería → Sin restricciones» y por qué, y ya recibe avisos aunque no lo cambie; a Doña Lupe no le sale nada de eso.

**Pedidos y el personal (T-4.71).** El aviso fijo de AC-45.18 cuenta a los dos: sin un teléfono del dueño ni un correo, dice «Nadie va a recibir» si tampoco hay un aparato del personal que pueda recibir en ese momento, y si lo hay, que a él no le va a llegar. Al dueño le sigue interesando: es a quien se escala.

### Quién podría abusar

| Quién | Qué intenta | Qué pasa |
|---|---|---|
| **Un bromista sentado** | Pedir y pedir para que le suene al personal | Un aviso por revisión y aparato como mucho, y sólo si nadie atiende. Para pedir necesita la llave (Spec 004) |
| **Alguien que ya no trabaja ahí** | Seguir leyendo mesas y horas en su teléfono | Se corta con su baja o con la de su aparato, y se mira en cada envío |
| **Quien tome la tablet de la barra** | Leer los avisos en la pantalla bloqueada | Lee mesa y hora. Es lo mismo que ya enseña la tablet encendida |
| **Un sábado lleno, sin ataque** | — | 12 avisos por hora y aparato como mucho, que en la pantalla son uno que se actualiza |

### Lo que decidió la maestra y Calvin puede cambiar

1. **Si no hay nadie del personal que pueda recibirlo, al dueño le llega a los 10 minutos** (AC-45.33). Sin eso, un dueño que atiende solo se enteraría a los 25.
2. **Un aparato que lo enseña no calla a los demás:** a todos los que están en turno les suena.
3. **Sirve también en tabletas y computadoras del local,** porque ninguna calla a nadie.

## 16. Enmienda del 31 de diciembre de 2026: al personal, también en el momento (B72)

**Lo que dijo Calvin:** el 30, que el sonido de la app «no se escucharía en un restaurante con ruido. Se puede agregar vibración?». El 31 probó que una notificación hace vibrar su iPhone 16 Pro Max (iOS 27.2) encendido y bloqueado, con silencio y sin él («todo funciono»), y eligió **«Cada comanda nueva y cada llamada de una mesa»**. Una página abierta no puede hacer vibrar un iPhone ([caniuse](https://caniuse.com/vibration), leído el 30 de diciembre).

| Sábado | A quién | Cómo |
|---|---|---|
| 21:00, la mesa 4 manda su orden | Al personal en turno, los mismos aparatos de AC-45.30 | Notificación en segundos: «Mesa 4: pedido nuevo» **[texto por aprobar]** |
| 21:03, la mesa 7 llama | Los mismos | «La mesa 7 llama» **[texto por aprobar]** |
| Entre 21:10 y 21:15, la 4 sigue sin atender | Los mismos | El aviso de §15, igual que hoy |
| Entre 21:25 y 21:30 | Además, al dueño | Igual que hoy |

Carta no reparte mesas entre meseros: vibra el teléfono de todo el personal en turno.

### Criterios

- **AC-45.39** — CUANDO una mesa mande una comanda o llame al mesero, EL sistema DEBERÁ notificarlo una vez, en menos de 10 s **[supuesto]**, a cada aparato que hoy recibiría el aviso de los 10 minutos (AC-45.30), y a ninguno más, sin hacer esperar a quien la mandó.
- **AC-45.40** — SI la misma mesa vuelve a mandar o a llamar antes de un minuto **[supuesto]**, ENTONCES NO DEBERÁ salir otra notificación de esa mesa; en la app se sigue viendo y sonando, y los avisos de §15 no cambian.
- **AC-45.41** — QUE un aparato enseñe la notificación del momento NO DEBERÁ contar como visto para los avisos de los 10 y los 25 minutos.
- **AC-45.42** — LA notificación del momento DEBERÁ decir sólo la mesa y si es un pedido o una llamada, nunca un apodo, un platillo ni una nota; al tocarla DEBERÁ abrirse esa mesa y, SI la sesión ya terminó, la entrada con PIN.
- **AC-45.43** — MIENTRAS alguien tenga la app del personal a la vista en un aparato que lo permita, ESE aparato NO DEBERÁ enseñar además la notificación del momento: la app ya suena. En un iPhone puede salir las dos veces.

### Escenarios

- **AC-45.39** · Dado Marisol con su iPhone bloqueado en el delantal y sus avisos activados, y Beto, que salió a las 18:00 · Cuando la mesa 4 manda su orden · Entonces vibra el de Marisol en segundos y el de Beto no; quien confirmó recibe su respuesta aunque el servicio de Apple esté colgado.
- **AC-45.40** · Dado que la mesa 4 acaba de avisar · Cuando manda otra comanda a los 20 segundos · Entonces no vuelve a vibrar por la 4; si en ese momento llama la 7, sí.
- **AC-45.41** · Dado que el iPhone de Marisol enseñó «Mesa 4: pedido nuevo» y nadie la atendió · Cuando pasan 10 minutos · Entonces le vuelve a sonar.
- **AC-45.42** · Dado un pedido de Ana con una nota para la cocina · Cuando sale la notificación · Entonces dice la mesa y nada de Ana ni de su nota.
- **AC-45.43** · Dado Marisol con la app abierta en un Android · Cuando la mesa 4 manda su orden · Entonces la app suena y vibra una vez, y no sale la notificación.

### Quién podría abusar

| Quién | Qué intenta | Qué pasa |
|---|---|---|
| **Un bromista sentado** | Mandar una comanda tras otra para que vibren todos los teléfonos | Una vibración por mesa y minuto como mucho. Para pedir necesita la llave (Spec 004), y llamar ya tiene su espera de 3 minutos |
| **Quien sólo escaneó el QR** | Hacer vibrar al personal desde fuera | Nada: sin la llave no manda ni llama (A14) |
| **Un sábado lleno, sin ataque** | — | Una vibración por comanda y por llamada: es lo que se pidió. Quien no la quiera quita los avisos de su aparato |

### Lo que decidió la maestra y Calvin puede cambiar

1. **Al dueño no le vibra en el momento.** Le sigue llegando a los 25 minutos, o a los 10 si nadie del personal puede recibir. Si atiende mesas, activa los avisos en la app del personal de su teléfono.
2. **Una vibración por mesa y minuto** (AC-45.40).
3. **Si la del momento se pierde, no se repite.** De una comanda queda la de los 10 minutos; de una llamada, lo que ya enseña la app.

**Datos por conseguir, con el primer restaurante:** cuántas vibraciones por noche le tocan a cada quien y si alguien apaga los avisos por eso (se pregunta la primera semana); si un minuto por mesa es poco o mucho.
