# Spec 007 — Avisos al dueño fuera del panel

**Fecha:** 2026-12-23 · **Estado:** borrador · **Pedida por:** Calvin (tarjetas B21 y B22) · **Historia:** US-45 (nueva) · **ADR:** [ADR-025](../../mvp/adr/ADR-025-avisos-fuera-del-panel.md) (propuesta) · **Base:** T-4.29 (el correo de hoy), Spec 005 (el panel en su dirección)

---

## 0. En una página

**Preguntaste si se puede avisar al dueño con una notificación en lugar de un correo, y si eso afecta los números de infraestructura y hardware.** Se puede, y no los mueve: en el peor caso, 3 centavos de dólar al mes con 28 restaurantes y 30 centavos con 280 ([cuentas](../../mvp/adr/ADR-025-avisos-fuera-del-panel.md), §9). Los avisos no piden más servidor, memoria ni disco; cuántos restaurantes caben en lo que pagas hoy es otra cuenta y no cambia.

El que tiene límite es el correo: 100 al día gratis **entre todos los restaurantes**. El 101 no sale ni se cobra. Quitar ese límite cuesta 20 dólares al mes.

**Cómo se ve.** Sábado. La mesa 7 pide a las 21:04 y nadie la atiende. Doña Lupe está en su casa. Entre las 21:14 y las 21:20 suena su teléfono, aunque esté bloqueado:

> **3 comandas sin atender · La Ceiba**
> La más antigua: mesa 7, desde las 21:04.

La toca, se abre Pedidos y le llama a Marisol, la mesera. Si el teléfono estaba apagado, unos 5 minutos después sale un correo.

**No es al segundo.** Carta espera 10 minutos antes de dar por olvidada una comanda y revisa cada 5, como hoy. Los 10 se pueden bajar: pídeselo a la maestra.

| Aparato | ¿Le llega? |
|---|---|
| iPhone (iOS 16.4 o más nuevo) | Según Apple, sí. Antes hay que poner el panel en la pantalla de inicio y entrar otra vez ahí. **Falta probar que se pueda entrar** |
| Android con Chrome | Según Google, sí, sin instalar nada y con Chrome cerrado. **Falta verlo en un teléfono** |
| Computadora con Chrome | Sólo si Chrome sigue abierto |

**Lo que conviene saber:**
1. **Ningún servicio promete entregar.** Por eso el teléfono le confirma a Carta que enseñó el aviso, y si ninguno confirma, sale el correo. Confirmar es enseñarlo, no leerlo: también confirma un teléfono en silencio, o uno viejo en un cajón. Conviene activar sólo el que traes.
2. **El correo ya no se manda a ciegas.** Si es el mismo con el que el dueño entra, sirve de inmediato. Si es otro, quien lo recibe tiene que tocar un botón. **Mientras no lo toque, por correo no le llega nada**, y su panel se lo dice.
3. **Al tocar «Salir» del panel, ese aparato deja de avisar.**

**Qué tienes que decidir.** Recomiendo (a) en las cuatro; el porqué está en §7.

| | (a) | (b) |
|---|---|---|
| **1. ¿Qué construimos?** | Todo. Antes de la última tarea lo pruebas en tu iPhone. Si no se puede entrar, paramos y decides si sale sólo para Android y computadoras | Sólo el correo con botón. Pierdes: el aviso sigue siendo un correo, que dijiste que no sirve para algo urgente |
| **2. ¿Qué se lee con el teléfono bloqueado?** | Restaurante, mesa y hora. Pierdes: quien vea el teléfono sabe que el restaurante va atrasado. En algunos iPhone el texto quizá sólo salga al reconocer tu cara; lo verás en la prueba | «Revisa Pedidos». Pierdes: hay que abrirlo para saber si es grave |
| **3. Si un teléfono confirmó, ¿sale también el correo?** | No. Pierdes: si ese teléfono nadie lo ve, nadie más se entera | Sí, siempre los dos. Pierdes: dos avisos por lo mismo, y los 100 correos del día se acaban antes |
| **4. En el iPhone, ¿se puede entrar pegando el enlace del correo?** | Sí, sólo en la app instalada. Pierdes una defensa: hoy les decimos a los dueños que Carta *nunca* pide pegar un enlace. Quien se haga pasar por Carta y consiga que se lo peguen en una página falsa **entra a su panel** | No, sólo con Google. Pierdes: quien no usa Google no tendría avisos en iPhone, y si Google falla ahí, no entra nadie |

Contesta, por ejemplo, «1a, 2a, 3a, 4a». Con la 1a apruebas también las nueve cosas que decidí por ti (§14). Las que más se notan: le avisa sólo al dueño, no al gerente ni al capitán; una comanda que ya avisó no vuelve a sonar; y una computadora o una tablet reciben el aviso, pero no detienen el correo.

**Tamaño:** cuatro tareas. Las cuatro de la llave de la mesa (T-4.22 a T-4.25), que eran parecidas, se hicieron en dos días (04 §11). La del correo puede entrar ya; las otras tres esperan la mudanza del panel (P11). A ti te toca crear una llave en Railway y probar en tres aparatos (§6).

**Si algo sale mal:** quitas la llave en Railway (§6, F) y los avisos vuelven a salir por correo, a quien lo tenga comprobado.

---

## 1. Problema

Desde T-4.29, Carta le escribe al dueño cuando una comanda lleva más de 10 minutos sin atender. Tiene dos fallas:

- **El correo no se ve a tiempo.** Doña Lupe lo revisa el domingo. Una comanda olvidada necesita que alguien se entere en minutos.
- **Nadie sabe de quién es el buzón.** Una letra mal puesta le manda los pedidos de La Ceiba a un desconocido, y a Doña Lupe no le llega nada. En producción el correo sigue apagado por eso (P8).

**Resultado esperado.** Cuando una comanda pasa de 10 minutos sin atender, el dueño se entera en su teléfono en la revisión siguiente (cada 5 minutos), o por correo una después. Mueve G1 (comandas perdidas, meta 0).

**US-45** — Como dueña, quiero que mi teléfono me avise cuando una mesa lleva demasiado sin que la atiendan, para llamar al restaurante antes de que se vayan.

---

## 2. Lo que ve cada quien

**Pantallas revisadas en el prototipo.** «P13 · Configuración» (`prototipo/js/admin-ops.jsx`, `AdminSettings`) tiene una tarjeta **«Notificaciones»** con cuatro interruptores. Aquí se construye sólo el primero, «Demoras en cocina», con el umbral que ya existe (10 minutos, no 25). «Reseñas nuevas», «Propinas del equipo» y «Resumen diario» no entran: los dos primeros son de funciones que la v1 no tiene. «Inicio» (`admin-core.jsx`) enseña «Mesa 12 demorada en cocina», que lleva al pedido: de ahí sale a dónde lleva tocar el aviso. El prototipo no dibuja el permiso del teléfono, la instalación ni la comprobación del correo.

La tarjeta vive en **Ajustes → Avisos**. En Pedidos sale una vez «¿Te avisamos en este teléfono?», que lleva ahí y se puede cerrar.

### 2.1 Primera vez, en un iPhone

1. En Safari, la tarjeta no enseña un botón, sino los pasos: **Compartir** → **Agregar a Inicio** → **Abrir como app web** (si sale) → **Agregar**.
2. Abre «Carta Panel» desde el ícono. Le pide entrar: la app no comparte la sesión con Safari.
3. Entra con Google. Si entra con su correo, pide el enlace desde ahí, lo copia en Mail y lo pega en «Pega aquí el enlace» (`[ACLARAR-4]`). Si sólo lo toca, se abre Safari y no la app. Esa caja sale sólo en la app instalada y sólo después de pedir el enlace.
4. Ajustes → Avisos → **Activar en este teléfono**. El iPhone pregunta y ella toca **Permitir**.
5. Llega una de prueba: «Listo. Aquí te avisaremos · La Ceiba». La tarjeta dice «Activado» sólo cuando el teléfono la confirma.

### 2.2 Primera vez, en un Android

1. Ajustes → Avisos → **Activar en este teléfono** → **Permitir**.
2. Llega la de prueba.
3. La tarjeta sugiere instalar el panel: Chrome puede quitarle el permiso a un sitio que se usa poco y avisa mucho, y a uno instalado no.

### 2.3 Si dice que no

- **No permitir:** «Este teléfono no te va a avisar. Te escribimos a lupe@…», con los pasos para cambiarlo en los ajustes del teléfono. El navegador no deja volver a preguntar. Sin correo comprobado dice, en cambio: «Así nadie te va a avisar».
- **Cierra la pregunta sin contestar:** el botón sigue ahí.
- **iPhone viejo o navegador sin avisos:** «Este navegador no puede avisarte. Te escribimos por correo.»

En ningún caso se insiste con ventanas.

### 2.4 El correo

Debajo del campo **Correo** de Ajustes, uno de estos:

| Estado | Qué dice |
|---|---|
| Es el de su cuenta | «Comprobado. Es el correo con el que entras.» |
| Esperando el botón | «Te mandamos un correo. Ábrelo y toca "Sí, avísenme aquí". Mientras, no te avisamos por correo.» · **Mandar otra vez** |
| Comprobado | «Comprobado.» |
| Alguien dijo que no es suyo | «Quien recibe en ese correo dijo que no es para él. Escribe otro.» |
| Vacío | «Sin correo no hay respaldo si tu teléfono está apagado.» |
| Hoy ya no caben más comprobaciones | «Hoy ya no podemos mandar otro. Con el correo con el que entras no hace falta.» |

---

## 3. Criterios de aceptación

**El correo comprobado (B22)**

- **AC-45.1** — CUANDO el dueño guarde un correo que no es el de su cuenta, EL sistema DEBERÁ mandar ahí un solo mensaje con un botón, y ningún aviso hasta que alguien lo confirme.
- **AC-45.2** — CUANDO el correo guardado sea el de la cuenta con la que se entró, ya verificado por quien da el acceso, EL sistema DEBERÁ darlo por comprobado sin mandar nada.
- **AC-45.3** — CUANDO alguien abra el enlace, LA página DEBERÁ decir qué restaurante quiere avisar ahí, y comprobar el correo sólo al tocar el botón.
- **AC-45.4** — CUANDO quien abre el enlace diga que no es para él, EL sistema DEBERÁ dejar de escribirle por ese restaurante, aunque el enlace haya vencido, decírselo al dueño y no quitarle el respaldo a otro restaurante que ya lo tenía comprobado. EL rechazo DEBERÁ caducar a los 90 días, o antes si el dueño entra con esa cuenta.
- **AC-45.5** — SI el correo cambia, sale otro mensaje o el enlace cumple 24 horas, ENTONCES ese enlace DEBERÁ dejar de servir para comprobar.
- **AC-45.6** — MIENTRAS el correo falte o no esté comprobado, Ajustes DEBERÁ decir que por ahí no llega nada y cómo arreglarlo.
- **AC-45.7** — SI se piden más comprobaciones de las que caben, ENTONCES EL sistema DEBERÁ negarse sin mandar nada, decir cuándo se puede otra vez y recordar que el correo de la cuenta no necesita mensaje.
- **AC-45.8** — CUANDO se abra el panel de un restaurante cuyo correo es anterior a este cambio, EL sistema DEBERÁ comprobarlo solo si es el de la cuenta, y pedirlo si no.

**Activar**

- **AC-45.9** — CUANDO el dueño toque «Activar», EL panel DEBERÁ pedir el permiso del teléfono, y nunca antes.
- **AC-45.10** — CUANDO se active un aparato, EL sistema DEBERÁ mandarle una notificación de prueba y decir «Activado» sólo cuando ese aparato la confirme.
- **AC-45.11** — MIENTRAS el navegador necesite el panel instalado para avisar, LA tarjeta DEBERÁ enseñar cómo instalarlo en lugar del botón.
- **AC-45.12** — SI la persona niega el permiso, ENTONCES EL panel DEBERÁ decir por dónde se le avisará y cómo cambiarlo, sin volver a preguntar solo.
- **AC-45.13** — DONDE la app esté instalada en un iPhone, LA pantalla de acceso DEBERÁ dejar entrar pegando el enlace del correo.

**Avisar**

- **AC-45.14** — CUANDO una comanda pase de 10 minutos sin atender, EL sistema DEBERÁ notificar, en la revisión siguiente, a los aparatos de los dueños de ese restaurante, y sólo a ellos.
- **AC-45.15** — LA notificación DEBERÁ decir sólo el restaurante, cuántas comandas siguen sin atender, y la mesa y la hora de la más antigua.
- **AC-45.16** — SI en la revisión siguiente ningún teléfono la confirmó y la comanda sigue sin atender, ENTONCES EL sistema DEBERÁ avisar al correo comprobado.
- **AC-45.17** — CUANDO un teléfono confirme una notificación, EL sistema NO DEBERÁ mandar correo por las comandas que llevaba, y sólo por ésas.
- **AC-45.18** — SI no hay ningún teléfono activado, o el servicio los rechazó todos, ENTONCES EL correo DEBERÁ salir en esa misma revisión.
- **AC-45.19** — CUANDO llegue una notificación del mismo restaurante, DEBERÁ sustituir a la anterior y volver a sonar.
- **AC-45.20** — CUANDO se toque la notificación, EL panel DEBERÁ abrir Pedidos de ese restaurante, en la ventana que ya estaba abierta si la hay.
- **AC-45.30** — SI el correo de respaldo no se puede mandar, ENTONCES EL sistema DEBERÁ repetir la notificación en cada revisión hasta que se confirme, alguien atienda la comanda o se llegue al tope.
- **AC-45.33** — MIENTRAS haya un teléfono activado o un correo comprobado, LA confirmación de una computadora NO DEBERÁ dar por avisada ninguna comanda.
- **AC-45.21** — SI un restaurante pasa de su tope de notificaciones del día, ENTONCES sus avisos DEBERÁN seguir por correo.

**Dejar de avisar**

- **AC-45.22** — CUANDO el dueño salga del panel o quite un aparato desde otro, ESE aparato DEBERÁ dejar de recibir, también si al salir no había red.
- **AC-45.23** — MIENTRAS la persona no sea dueña activa de un restaurante activo, EL sistema NO DEBERÁ notificarle nada de él.
- **AC-45.24** — CUANDO otra cuenta entre en el mismo navegador, ESE aparato NO DEBERÁ recibir los avisos de la cuenta anterior.
- **AC-45.25** — SI el servicio de avisos contesta que un aparato ya no existe, ENTONCES EL sistema DEBERÁ olvidarlo.
- **AC-45.31** — CUANDO se abra el panel en un aparato que ya no recibe, por la razón que sea, LA tarjeta DEBERÁ decirlo y ofrecer activarlo otra vez, sin activarlo sola. SI no se pudo preguntar al servidor, ENTONCES NO DEBERÁ quitar nada.

**Protegerse**

- **AC-45.26** — EL sistema DEBERÁ enviar sólo a los servicios de avisos de los navegadores conocidos, y rechazar cualquier otra dirección al activar y al enviar.
- **AC-45.32** — SI el servicio rechaza el envío de un aparato, ENTONCES los demás aparatos y restaurantes DEBERÁN seguir recibiendo, y ese aparato NO DEBERÁ borrarse salvo que el servicio diga que ya no existe.
- **AC-45.27** — LA dirección de un aparato y un correo NO DEBERÁN aparecer en registros, reportes de error, métricas ni respuestas a otra persona.
- **AC-45.28** — EL panel DEBERÁ llegar siempre de la red: lo que recibe los avisos no guarda ni contesta páginas.
- **AC-45.29** — SI cambia la llave de Carta o se vuelve a una versión anterior, ENTONCES los avisos DEBERÁN seguir por correo, y el panel ofrecer «Volver a activar» cuando se avance.

---

## 4. Escenarios

La Ceiba, sábado. Doña Lupe es la dueña y entra con `lupe@…`. Marisol atiende. Ernesto es el gerente.

- **AC-45.1** · Dado que escribió `hola@laceiba…` · Cuando guarda · Entonces a ese correo llega un mensaje, y la comanda vieja de la mesa 7 no le manda nada.
- **AC-45.2** · Dado que escribió `lupe@…` · Cuando guarda · Entonces dice «Comprobado» y no sale ningún mensaje.
- **AC-45.3** · Dado un programa de correo que abre solo los enlaces · Cuando lo abre · Entonces el correo sigue sin comprobar; al tocar «Sí, avísenme aquí», queda comprobado.
- **AC-45.4** · Dado que se equivocó en una letra · Cuando la persona de ese buzón toca «No es para mí» · Entonces La Ceiba no le vuelve a escribir en 90 días y Doña Lupe lo lee en Ajustes. Y si un restaurante falso pone el correo bueno de La Ceiba y lo rechazan, La Ceiba conserva su respaldo.
- **AC-45.5** · Dado un enlace para `hola@…` · Cuando ella cambia a `caja@…` y alguien toca el primero · Entonces dice «Este enlace ya no sirve», y ninguno queda comprobado.
- **AC-45.6** · Dado un correo sin comprobar · Cuando abre Ajustes · Entonces lee que por ahí no le llega nada.
- **AC-45.7** · Dado que ya pidió tres · Cuando pide otra · Entonces lee a qué hora puede, y no sale nada.
- **AC-45.8** · Dado que La Ceiba tenía `lupe@…` desde octubre · Cuando abre el panel · Entonces queda comprobado sin que toque nada.
- **AC-45.9** · Dado que entra a Ajustes por primera vez · Cuando la página carga · Entonces el teléfono no pregunta nada; pregunta al tocar «Activar».
- **AC-45.10** · Dado que permitió · Cuando la de prueba aparece · Entonces la tarjeta cambia a «Activado»; si en 30 segundos no aparece, dice «No nos llegó la confirmación. Prueba otra vez».
- **AC-45.11** · Dado su iPhone, en Safari · Cuando abre Avisos · Entonces ve los cuatro pasos y ningún botón que no sirva.
- **AC-45.12** · Dado que tocó «No permitir» · Cuando vuelve al día siguiente · Entonces lee que le escribimos por correo y cómo cambiarlo.
- **AC-45.13** · Dada la app instalada · Cuando copia el enlace de Mail y lo pega · Entonces entra sin pasar por Safari.
- **AC-45.14** · Dada la comanda de la mesa 7 de las 21:04 · Cuando la revisión de las 21:15 la ve sin atender · Entonces suena el teléfono de Doña Lupe, y no el de Ernesto ni el del dueño de otro restaurante.
- **AC-45.30** · Dado su teléfono sin red y el servicio de correo caído · Cuando el teléfono vuelve a las 21:27 · Entonces suena en ese momento: el aviso repetido de las 21:25 todavía vale.
- **AC-45.33** · Dado que no hay correo comprobado, el teléfono no tiene red y la computadora de la oficina confirma a las 21:15 · Cuando el teléfono vuelve a las 21:23 · Entonces suena con el aviso repetido de las 21:20.
- **AC-45.15** · Dado que Ana pidió «sin nuez, soy alérgica» · Cuando sale el aviso · Entonces no dice Ana, ni el platillo, ni la nota.
- **AC-45.16** · Dado su teléfono sin batería · Cuando llega la revisión de las 21:20 · Entonces sale el correo.
- **AC-45.17** · Dado que su teléfono confirmó a las 21:15 · Cuando llega la de las 21:20 · Entonces no sale ningún correo por la mesa 7. Pero si a esa hora sólo confirmó el aviso de su otro restaurante, el de La Ceiba sí sale.
- **AC-45.18** · Dado que sólo activó la computadora de la oficina · Cuando se olvida una comanda · Entonces la notificación y el correo salen a la vez.
- **AC-45.19** · Dado el aviso de las 21:15 sin leer · Cuando llega otro a las 21:25 · Entonces ve uno solo, el nuevo, y vuelve a sonar.
- **AC-45.20** · Dado que tiene dos restaurantes y el panel abierto en el otro · Cuando toca el aviso · Entonces esa ventana pasa a Pedidos de La Ceiba.
- **AC-45.21** · Dado que ya salieron 72 en 24 horas · Cuando se olvida otra · Entonces sale por correo.
- **AC-45.22** · Dado que perdió el teléfono · Cuando toca «Quitar» desde su computadora · Entonces el perdido no vuelve a sonar.
- **AC-45.23** · Dado que dio de baja La Ceiba · Cuando pasa el tiempo · Entonces no recibe nada; si la vuelve a abrir, recibe otra vez sin tocar nada.
- **AC-45.24** · Dado que Ernesto entra con su cuenta en la tablet de Doña Lupe · Cuando se olvida una comanda · Entonces esa tablet no suena, aunque Doña Lupe no haya tocado «Salir» y Ernesto no active nada.
- **AC-45.25** · Dado que borró la app de su iPhone · Cuando sale el aviso siguiente · Entonces ese iPhone desaparece de la lista y sale el correo.
- **AC-45.31** · Dado que quitó su iPhone desde la computadora · Cuando abre el panel en él · Entonces lee «Este teléfono ya no recibe avisos» y el botón **Activar**. Si en ese momento falla la red, no cambia nada.
- **AC-45.32** · Dado un restaurante falso con un aparato que el servicio siempre rechaza · Cuando se olvida una comanda en La Ceiba · Entonces el teléfono de Doña Lupe suena igual. Y si una versión de Carta manda algo mal hecho toda la tarde, su teléfono vuelve a sonar en la hora siguiente a corregirla, sin activarlo otra vez.
- **AC-45.26** · Dado alguien que activa a mano una dirección de la red interna de Carta · Cuando la manda · Entonces se rechaza y Carta no llama a ningún lado.
- **AC-45.27** · Dado un envío que falla · Cuando el error llega a Sentry · Entonces no trae ni la dirección ni el correo. Un envío que sale bien tampoco deja la dirección en el registro.
- **AC-45.28** · Dado que se publica una versión nueva · Cuando recarga el panel · Entonces ve la nueva a la primera.
- **AC-45.29** · Dado que Calvin hizo Rollback y después avanzó · Cuando se olvida una comanda · Entonces sale el correo, y al abrir el panel lee «Volver a activar».

---

## 5. Quién podría abusar

Por cada aviso y cada tope: quién lo provoca desde fuera y a quién deja fuera.

| Quién | Qué intenta | Qué pasa |
|---|---|---|
| **Alguien en la calle** | Hacer sonar el teléfono de Doña Lupe | No puede: hace falta una comanda, y para pedir hay que entrar a la mesa con la llave (Spec 004) |
| **Un bromista sentado** | Pedir y pedir | Un aviso por revisión como mucho, 12 por hora, y sólo si nadie atiende. Es justo lo que ella quiere saber |
| **Quien quiere molestar a un tercero** | Poner su correo en restaurantes falsos | Le llegan 6 mensajes en 24 horas como mucho. Con «No es para mí» en tres restaurantes distintos, ninguno más. Con puntos de Gmail se cuela alguno: ahí frena el tope de 15 |
| **Cuentas falsas** | Gastar las 15 comprobaciones del día, o las 6 de `hola@laceiba…` | Lo logran con 5 cuentas, o con 2. Deja sin comprobar, ese día, a quien use **otro** correo. Lo ya comprobado no cambia. El de la cuenta sigue sirviendo, y a Carta le llega el aviso. Riesgo aceptado |
| **Un robot que abre enlaces** | Comprobar solo | Abrir no cuenta; hay que tocar |
| **Un dueño con malas ideas** | Que Carta llame a una dirección interna | Lista cerrada de cuatro servicios, al guardar y al enviar |
| **Quien robe la base** | Mandarle avisos falsos a los dueños | No puede sin la llave, que no está en la base |
| **Quien tenga el teléfono desbloqueado** | Quitar los avisos | Puede: ya puede hacer todo en el panel. Queda el correo |
| **Quien vea el teléfono en la mesa** | Leer el aviso | Lee restaurante, mesa y hora. Nada de los comensales (`[ACLARAR-2]`) |
| **Quien activa un aparato roto a propósito** | Que el servicio rechace a Carta y se callen todos | Sólo su aparato queda fuera, y a la tercera descansa |
| **Quien quiera callar a Carta** | Confirmar avisos ajenos | El acuse es de un solo uso y viaja cifrado: sólo lo tiene ese aparato |
| **Restaurantes falsos con muchos aparatos** | Atrasar a los de verdad | 5 aparatos por persona, primero quien menos avisos lleva, y lo que no salga va por correo |

**Un sábado lleno, sin ningún ataque.** La Ceiba, desbordada, deja comandas sin atender de 20:00 a 24:00. Son 48 revisiones: 48 notificaciones como mucho, que en la pantalla son una sola que se actualiza. Con el tope de 24 del correo, la 25.ª no habría salido.

**Lo que no se cubre:** un teléfono en «No molestar» confirma y no suena; ahí Carta cree que avisó. Un correo que Resend acepta y después rebota, justo cuando el teléfono no tiene red, tampoco avisa a nadie.

---

## 6. Los pasos de Calvin

«El panel de staging» es hoy `staging.carta.cooking/admin`, y `panel-staging.carta.cooking` después de la mudanza. La maestra te avisa cuándo toca cada parte. Si algo no se parece a lo escrito, para y dilo; nunca mandes una captura donde se lea una llave.

**A. El correo con botón (T-4.58)**
1. Entra al panel de staging → **Ajustes**. Si el **Correo** es con el que entras, debajo dice «Comprobado».
2. Cámbialo por otro correo tuyo → **Guardar cambios**. Debajo dice que te mandamos uno.
3. Abre ese correo y toca **Sí, avísenme aquí**. Si en 5 minutos no llega, mira en spam y toca **Mandar otra vez**; si tampoco, escribe «A no llegó».
4. Vuelve a Ajustes y recarga: «Comprobado». Deja otra vez tu correo de siempre.
5. Escribe «A listo».
6. **El correo en producción, otro día.** Primero sale la versión que lleva esta tarea. Después pones ahí la llave de Resend, como dice tu tarjeta P8, y escribes «Resend listo». En ese orden: con la llave antes, Carta escribiría a correos sin comprobar.

**B. La llave de avisos en staging (después de T-4.59)**
1. En Windows, abre **PowerShell**, pega esta línea y pulsa Enter. Es el mismo *comando* con el que hiciste `SECRET_KEY`, pero la llave tiene que ser **nueva**:
   ```powershell
   $b = New-Object byte[] 32; [System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b); [Convert]::ToBase64String($b)
   ```
2. PowerShell contesta con una línea de 44 caracteres. Puede traer `+` y `/`, y termina en `=`: cópiala entera, con el `=`. **Ésa** es la llave. Guárdala en tu gestor de contraseñas como «Carta AVISOS_LLAVE staging».
3. [railway.com](https://railway.com) → tu proyecto → arriba, **staging** → **api** → **Variables** → **New Variable**. Nombre: `AVISOS_LLAVE`. Valor: la línea entera. **Add**.
4. En esa variable, **⋮ → Seal**. Luego **Deploy**. Espera a que diga **Active**.
   - **Si sale en rojo**, sigue corriendo lo de antes: nadie se queda sin servicio. Lo más probable es que la llave quedara incompleta: **⋮ → Edit**, pégala otra vez y **Deploy**. Si vuelve a salir en rojo, escribe «B rojo».
5. Escribe «B listo». La maestra comprueba que quedó.

**C. Los teléfonos (T-4.60). Esta prueba decide si seguimos**

Antes: quita el modo silencio y «No molestar». Ten abierto el panel de staging en tu computadora, con la misma cuenta. «Avisos» es siempre **la tarjeta Avisos dentro de Ajustes del panel**, no los ajustes del teléfono. Si no tienes Android, pide uno prestado; sin él se puede seguir, pero hay que probarlo antes del piloto.

| | Haz esto | Debe pasar |
|---|---|---|
| **1 · iPhone** | Abre el panel de staging en Safari → **Compartir** → **Agregar a Inicio** → **Agregar**. Si ves **Abrir como app web**, déjalo encendido; si no lo ves, sigue | Sale el ícono «Carta Panel» |
| **2 · iPhone** | Ábrelo desde el ícono y entra con Google | Entras. Si no, anota qué salió y sigue con el 3 |
| **3 · iPhone** | Si entraste, toca **Salir**. Pide el enlace con tu correo ahí mismo. En tu correo **no toques** el botón: deja el dedo encima → **Copiar enlace**. Vuelve a «Carta Panel» y pégalo en **Pega aquí el enlace**. Si lo tocaste sin querer, pide otro | Entras sin que se abra Safari |
| **4 · iPhone** | Avisos → **Activar en este teléfono** → **Permitir** | Llega «Listo. Aquí te avisaremos» y la tarjeta dice «Activado» |
| **5 · iPhone** | Bloquéalo. En tu computadora: Avisos → en la fila del iPhone, **Mandar una de prueba** | Suena. Dime si el texto se lee bloqueado o sólo cuando reconoce tu cara |
| **6 · iPhone** | Tócalo | Abre Pedidos |
| **7 · Android** | Abre el panel de staging en Chrome y entra con tu cuenta. Avisos → **Activar**, **sin instalar nada**. Cierra Chrome (deslízalo fuera de las apps recientes), bloquea el teléfono y **déjalo quieto 30 minutos**. Manda la de prueba | Suena en menos de 4 minutos |
| **8 · Computadora** | Avisos → **Activar**. Desde el panel en el teléfono, mándale una de prueba | Llega. Con Chrome cerrado puede no llegar, y no es falla |
| **9 · Android** | Toca **Salir**. En tu computadora, recarga Avisos | El Android ya no está en la lista de aparatos |

Escribe «C», los números que fallaron y los que no pudiste hacer.
- **Fallan el 2 y el 3:** no se sigue. Decides si sale sólo para Android y computadoras.
- **Falla uno de los dos:** se sigue, y el panel dirá en el iPhone sólo la forma que sirve.
- **Falla el 4, el 5 o el 7:** la maestra lo revisa antes de seguir, y repites ése.
- **Falla cualquier otro:** se arregla sin detener lo demás.

**D. El aviso de verdad (T-4.61), en staging**

Basta el iPhone: Safari hace de comensal y «Carta Panel» recibe. Ten abierto Pedidos en tu computadora.
1. En Avisos, deja sólo el iPhone: **Quitar** en los demás. En Ajustes, el correo debe decir «Comprobado».
2. Con la cámara del iPhone, escanea el QR de una mesa. En la computadora: Pedidos → esa mesa → **Dar entrada**, y escribe las seis cifras en el iPhone. Pide algo, confirma y bloquea el teléfono. Que nadie toque **Atender**. En 10 a 16 minutos suena. No debe llegar ningún correo por esa comanda.
3. En la computadora, toca **Atender**. Pide otra vez desde el iPhone y ponlo en **modo avión**, con el Wi-Fi apagado. En 15 a 22 minutos llega un correo; míralo en la computadora.
4. Espera 5 minutos más y quita el modo avión. No debe sonar por esa comanda: el aviso ya caducó.
5. Atiende la comanda y escribe «D listo».

**E. Producción**
1. La víspera, con los restaurantes cerrados, repite **B** con una llave **distinta**, «Carta AVISOS_LLAVE producción», y arriba **produccion** en lugar de **staging**. Saldrá **Active** aunque la llave esté mal: la versión que tienes ahí todavía no la usa.
2. Aprueba la versión como siempre. Es ella la que revisa la llave. **Si sale en rojo**, sigue corriendo la de antes: pega la llave otra vez (**⋮ → Edit**) y escribe «E rojo» antes de repetir.
3. Después, con el primer dueño a tu lado: Avisos → **Activar** → llega la de prueba. Si trae iPhone, primero los pasos 1 y 2 de la C, en su panel.

**F. Si hay que apagarlo**
Railway → el ambiente → **api** → **Variables** → en `AVISOS_LLAVE`, **⋮ → Delete** → **Deploy**. Los avisos vuelven al correo, a quien lo tenga comprobado. Guarda la llave: si vuelves a poner **la misma**, nadie tiene que activar otra vez.

---

## 7. Preguntas abiertas

- **[ACLARAR-1] ¿Qué construimos?** *Escenario:* si el iPhone no deja entrar en la app instalada, lo construido serviría sólo para Android y computadoras. **(a)** Todo, con la prueba en teléfonos después de la tercera tarea y antes de la última, que conecta los avisos de verdad. **(b)** Sólo el correo con botón, y las notificaciones después del piloto. **Recomiendo (a):** es lo que pediste, y si algo falla se sabe antes de la última tarea.
- **[ACLARAR-2] ¿Qué se lee con el teléfono bloqueado?** *Escenario:* Doña Lupe come con sus primas y su teléfono está sobre la mesa. **(a)** «3 comandas sin atender · La Ceiba. La más antigua: mesa 7, desde las 21:04». **(b)** «Carta: revisa Pedidos». **Recomiendo (a):** sabe si es grave sin desbloquear. No hay nada de los comensales, y quien quiera ocultarlo puede hacerlo en los ajustes de su teléfono.
- **[ACLARAR-3] Si el teléfono confirmó, ¿sale también el correo?** *Escenario:* el correo de Ajustes es el de Ernesto. Doña Lupe activa su teléfono y a Ernesto deja de llegarle. **(a)** No sale. **(b)** Salen siempre los dos. **Recomiendo (a),** con la tarjeta diciéndolo: «Mientras tu teléfono confirme, no escribimos a hola@…». Con (b), Ernesto se entera siempre y un teléfono en silencio queda cubierto, pero ella recibe dos por lo mismo y los 100 correos del día se acaban antes. Se puede cambiar después sin rehacer nada.
- **[ACLARAR-4] En el iPhone, ¿se puede entrar pegando el enlace del correo?** *Escenario:* Doña Lupe entra con su correo de Hotmail, no con Google. En su iPhone, el enlace se abre en Safari y no en la app instalada, que es la única que recibe avisos. **(a)** Sí: una caja que sale sólo en la app instalada y sólo después de pedir el enlace desde ahí. **(b)** No: en iPhone se entra sólo con Google. **Recomiendo (a),** porque con (b) quien no usa Google se queda sin avisos en iPhone. **Lo que cuesta:** la Spec 005 les dice a los dueños «Carta nunca te va a pedir […] que nos mandes o pegues un enlace», y esa frase los protege de un panel falso que les diga «pégalo aquí». Pasaría a ser: «Carta nunca te va a pedir una contraseña ni que nos mandes un enlace. Sólo se pega en el ícono Carta Panel de tu iPhone, cuando tú lo pediste.» Es más débil.

---

## 8. Fuera de alcance

- Avisar al personal con la app cerrada (ADR-025, «La extensión»). Al comensal, nunca.
- **Una mesa sin movimiento** (AC-30.13 y AC-30.14 de la Spec 001). La respuesta de Calvin a A21 fue sobre la pantalla abierta. Que ese aviso también le llegue al dueño fuera del panel sería otra pregunta para él; este borrador no lo propone.
- Otros motivos: reseñas, propinas, resumen diario, llamadas de mesa.
- Avisar a gerentes. Dueño es sólo el propietario (R2).
- Insistir con una comanda que ya se avisó. Como hoy.
- Elegir horario, sonido o umbral.
- Un enlace para darse de baja en cada correo de aviso. Lo contesta el abogado (P7).
- Rebotes de correo. Se siguen mirando a mano en Resend.

---

## 9. Tareas propuestas

Ids provisionales. En este orden.

### T-4.58 — El correo comprobado con un botón (B22)
**Depende de:** nada. Comparte Ajustes con T-4.55 y el correo del token con T-4.47: una después de la otra, y la segunda se adapta · **Carriles:** A, B, C y D · **Modelo:** Opus `xhigh` (decisión 10: migración y credenciales) · **Cuándo:** antes de poner la llave de Resend en producción
**Criterios:** AC-45.1 a AC-45.8, AC-45.27 (el correo)

**Entregable:**
1. Migración sólo de expansión: `restaurante.email_comprobado_huella` y `comprobacion_correo` (huella, restaurante, cuenta, hora, rechazo). La tabla entra en `SIN_CANDADO`, y su purga, en `TrabajoPeriodico` con su guarda.
2. `IdentidadFirebase` entrega el correo sólo con `email_verified` igual a `true`. No se guarda ni se registra.
3. `app/services/correo_comprobado.py`, con las reglas del ADR-025 §7. Comprobar va bajo `FOR UPDATE` del restaurante y vuelve a leer su correo. Contar y anotar un envío van bajo un candado único.
4. Las rutas del panel y las del enlace, sin sesión, con el pase firmado en el cuerpo (nunca en la dirección). Entran en `SIN_ID` de `test_aislamiento.py`.
5. La página del enlace y los textos de §2.4. El enlace se arma con la dirección del panel que haya: sirve antes y después de la mudanza.
6. `alertas.leer_destino` entrega el correo sólo si está comprobado. La semilla deja comprobado el de La Ceiba.
7. Si T-4.47 ya está, su correo al restaurante pide también que esté comprobado.
8. `docs/legal/`: el correo comprobado, en el inventario y en el aviso.

**Verificar:** `uv run pytest tests/unit/test_correo_comprobado.py tests/integration/test_correo_comprobado.py tests/integration/test_aislamiento.py`; vitest de Ajustes y de la página; la puerta completa. Mutaciones en rojo: comprobar al abrir; aceptar `email_verified` ausente; aceptar un enlace que no es el último; que un rechazo quite la comprobación de otro restaurante; que un enlace vencido no deje rechazar; contar sin el candado (diez peticiones a la vez); un rechazo que no caduca, o que deja comprobado a ese restaurante; mandar alertas sin comprobar.
**Marcha atrás:** primero quita `RESEND_API_KEY`, después Rollback. La versión anterior no conoce los correos sin comprobar ni los rechazos, y les escribiría.

### T-4.59 — El servidor de avisos: guardar aparatos, cifrar y mandar uno de prueba
**Depende de:** T-4.39 (la dirección del panel) y T-4.58 (su migración va antes) · **Carriles:** A, B, I (`app/core/`) · **Modelo:** Opus `xhigh` (decisión 10: cifrado, SSRF y migración) · **Cuándo:** después de la mudanza del panel, antes del piloto
**Criterios:** AC-45.10 (servidor), AC-45.22, AC-45.24, AC-45.26, AC-45.27, AC-45.31 (servidor)

**Entregable:**
1. Migración: `suscripcion_aviso` y `aviso_enviado` (ADR-025 §4), en `SIN_CANDADO`, con la purga de la segunda.
2. `app/core/webpush.py`: cifrado, firma y envío, sin saber de dueños ni de comandas. `Urgency: high`, `TTL`, `Topic` con una huella, y `navigate` en el contenido.
3. `Settings.AVISOS_LLAVE` (`SecretStr`), opcional. Con una llave que no sirve, no arranca y dice por qué sin enseñarla. Entra en `.env.example`, en `scripts/railway.py` como secreta y en el compose de `deploy/vps/`.
4. `app/services/aparatos_dueno.py`: activar (repetirlo no crea otra fila), preguntar si sigue viva y de quién es (con un «no» distinto de un fallo), listar, quitar, mandar una de prueba (20 por hora y persona [supuesto]; la de activar no cuenta) y recibir el acuse. Cinco aparatos bajo `FOR UPDATE` de la persona. Una de prueba no lleva comandas: su acuse no da por avisada ninguna.
5. Las rutas de `/admin/avisos`. El acuse no lleva sesión, contesta siempre lo mismo y cuenta en el límite por IP.
6. **La dirección, fuera de todo registro:** `httpx` y `httpcore` a `WARNING` en `app/core/registro.py`; `limpiar_evento` tacha los cuatro destinos; los errores, como `ErrorCorreo`.

**Verificar:** `uv run pytest tests/unit/test_webpush.py tests/integration/test_avisos_dueno.py tests/integration/test_aislamiento.py`, con el ejemplo del RFC 8291 armado de mitades y un servicio falso que contesta 201, 403, 404, 410, 429, 500, una redirección y nada; una captura del log de un envío que sale bien. Mutaciones en rojo: sufijo sin el punto (`malonotify.windows.com`); seguir redirecciones; aceptar una dirección de otra persona; contestar distinto a un acuse falso; quitar la urgencia.
**Marcha atrás:** quitar `AVISOS_LLAVE`, o Rollback. Las tablas se quedan y nadie las lee.

### T-4.60 — El panel recibe: instalar, activar y probar en teléfonos reales
**Depende de:** T-4.59, y T-4.40 a T-4.43 en `master` (Trusted Types nace en T-4.42) · **Carriles:** C, I (`app/core/`, `frontend/scripts/`) · **Modelo:** Sonnet `high`; el worker y la limpieza los relee la lente de seguridad en Opus · **Cuándo:** después de T-4.59
**Criterios:** AC-45.9 a AC-45.13, AC-45.19, AC-45.20, AC-45.22, AC-45.24, AC-45.28, AC-45.29, AC-45.31

**Entregable:**
1. `/admin/avisos/worker.js` y `/admin/panel.webmanifest`, enlazado desde `panel.html` (T-4.40 lo entrega sin manifiesto). En la tabla de reparto, sólo en el panel, `no-cache`, y en `comprobar_cabeceras.py`. El worker lee el aviso en sus dos formas (ADR-025 §3) y siempre enseña algo, aunque no lo entienda.
2. `liberarServiceWorker` por alcance: deja el de avisos y quita los demás, también al recuperarse de un trozo que falta.
3. La política `carta-avisos`.
4. Ajustes → Avisos (§2) y la tarjeta de una vez en Pedidos. «Salir» quita primero la suscripción. **Al abrir el panel**, en cada inicio de sesión, se pregunta si la suscripción sigue viva y es de quien entró; sólo un «no» claro la quita. Una marca local recuerda que ahí estaba activado.
5. Tocar el aviso: el worker manda un mensaje y trae la ventana al frente; el panel abre `Pedidos?r=<restaurante>`, sólo si está en la lista de la persona. Al abrirse, Pedidos cierra sus avisos. Nada espera a `serviceWorker.ready`: no se cumple.
6. Con el sí de `[ACLARAR-4]`, «Pega aquí el enlace», sólo en la app instalada y sólo después de pedirlo desde ahí. La frase de la Spec 005 §6.5 cambia en el mismo PR.
7. `verificar-panel.mjs`: activar, enseñar, sustituir, tocar, quitar, entrar con otra cuenta, la marcha atrás y que nada del panel sale de una caché. **Con `channel: 'chromium'`**: el Chromium reducido de Playwright niega siempre las notificaciones.

**Verificar:** `npm --prefix frontend test && npm --prefix frontend run build && node frontend/scripts/presupuesto.mjs && node frontend/scripts/verificar-panel.mjs`. Mutaciones en rojo: un `fetch` en el worker; limpiar todos los registros; pedir permiso al cargar; no preguntar de quién es al entrar; quitar la suscripción con un 503.
**Puerta:** los pasos B y C de §6. Si Calvin no puede entrar en la app del iPhone, no empieza T-4.61.
**Marcha atrás:** Rollback. Lo que pasa con las suscripciones está en ADR-025 §8.

### T-4.61 — Las comandas sin atender, por notificación y con correo de respaldo
**Depende de:** T-4.58, T-4.59 y la puerta de T-4.60 · **Carriles:** D · **Modelo:** Opus `xhigh` (decisión 10: concurrencia y plazos) · **Cuándo:** antes del piloto
**Criterios:** AC-45.14 a AC-45.18, AC-45.21, AC-45.23, AC-45.25, AC-45.29, AC-45.30, AC-45.32, AC-45.33

**Entregable:**
1. `Vigilante`: la regla de ADR-025 §5, decidida con `aviso_enviado` y no con la memoria, también para el correo y sus topes. La fila se escribe y se confirma **antes** de enviar. Un correo dudoso repite su fila, con el mismo texto y la misma `Idempotency-Key`, tres veces como mucho.
2. Quién es dueño, qué restaurante está activo y qué sigue sin atender se leen justo antes de cada envío. Ninguna transacción abierta durante un envío.
3. Los topes, el reparto y la clasificación de fallos de ADR-025 §5.
4. El correo dice por qué llega: «Tu teléfono no confirmó la notificación».
5. `/metrics`: enviados, confirmados y pasados a correo, sin nombrar a nadie. Con eso se sabe en el piloto cuántos se pierden.
6. `deploy/railway/README.md` §L, 05 y `docs/legal/` (los cuatro servicios y lo que ven).

**Verificar:** `uv run pytest tests/unit/test_alertas.py tests/integration/test_alertas.py`, con reloj y servicios falsos: el acuse en el otro proceso, un relevo a la mitad, una persona con dos restaurantes, el correo caído y un aparato que siempre da 403. Mutaciones en rojo: dar por avisado con un 201; que el acuse valga para el aparato y no para el envío; que la computadora calle al teléfono o al correo; que una prueba dé algo por avisado; no repetir con el correo caído; repetir un correo dudoso con otra clave; no releer el rol; que un 403 borre el aparato o detenga a los demás.
**Marcha atrás:** quitar `AVISOS_LLAVE`: en la revisión siguiente todo sale por correo, a quien lo tenga comprobado.

---

## 10. Datos por conseguir

| Dato | Cómo se consigue | Qué cambia |
|---|---|---|
| Si se puede entrar en la app instalada de un iPhone, con Google y pegando el enlace | Paso C | Si fallan los dos, se detiene |
| Si el iPhone acepta una suscripción de un worker que no manda en la página | Paso C | Si no, el alcance pasa a `/admin`, sin `fetch` |
| Si Android la enseña sin instalar y con Chrome cerrado | Paso C | El texto de §2.2 |
| A qué servidor avisa Edge | Un Edge real; el registro anota el nombre rechazado | La lista cerrada |
| Si Firefox la recibe cerrado | Un Firefox real. La página de Mozilla no dejó leerla | Nada: la computadora no detiene el correo |
| Cuánto tarda en un Android quieto media hora | Paso C, 7 | Los 4 minutos de vida |
| Si el iPhone enseña el texto bloqueado o al reconocer la cara | Paso C, 5 | Cuánto pesa `[ACLARAR-2]` |
| Si Resend acepta un correo que ya tiene en su lista de rebotados | Una dirección de prueba de Resend, en staging | Si lo acepta, hay que leer sus rebotes |
| Cuántas se confirman y en cuánto tiempo | `/metrics`, dos semanas de piloto | Los 4 minutos de vida y los topes |
| Cuánto pesa la respuesta al acuse a través de Cloudflare | Staging | El costo de §9 del ADR, que ya es de centavos |

---

## 11. Lo que se comprobó

23 de diciembre de 2026, con guiones fuera del repositorio. Chromium 159 sin ventana, Python 3.12, `cryptography` 50.0.2, 4 procesadores de 2.3 GHz.

| Qué | Qué se vio |
|---|---|
| Cifrado a mano contra el ejemplo del RFC 8291 | Igual byte por byte. Otra librería descifra lo que produce |
| Llave desde las 44 letras de PowerShell | Sirve, y de ahí sale la parte pública |
| Cifrar · firmar | 0.09 ms · 0.04 ms (mediana de 2,000) |
| Un envío completo contra un servidor local con TLS | 2,921 bytes de salida y 5.6 ms de CPU con conexión nueva; 1,350 bytes y 1.6 ms reusándola. La CPU incluye el servidor de prueba |
| Una fila con sus índices | 811 bytes (10,000 filas en PostgreSQL) |
| Worker que sólo recibe, junto a un `/sw.js` viejo | Conviven. Al quitar el viejo por alcance, el de avisos sigue recibiendo y la página queda sin controlador |
| Trusted Types exigido | Sin política el registro falla; con la política pasa |
| Dos avisos con la misma etiqueta | Queda uno, el nuevo |
| Un aviso que no se entiende | Se enseña uno genérico |
| Sin red al confirmar | El aviso se ve y el acuse no llega: saldría el correo |
| El archivo del worker contesta 404 o HTML | El instalado sigue enseñando avisos |
| Tocar el aviso con el panel abierto | El worker no puede mover la ventana (`navigate()` da error); un mensaje y traerla al frente, sí |
| El log de `httpx` con la configuración del repositorio | Escribe la dirección completa del aparato: T-4.59 lo calla |
| Google, con una dirección inventada | 410 con firma válida; 401 sin ella |
| Una fila de `aviso_enviado` con sus índices | 477 bytes |
| La regla de avisos, con un modelo de 278,329 comandas | ADR-025 §5 |

**La lectura que intentó romper el diseño** se hizo dos veces. La primera encontró 20 cosas: entre ellas, que la confirmación de un restaurante valía para otro, que la espera vivía en memoria y que la dirección salía en el log. La segunda encontró ocho más en los arreglos: las dos graves eran que la computadora callaba al teléfono y que un error de Carta podía borrar todas las suscripciones.

**No se probó:** un teléfono real, una entrega real por Google, Apple, Mozilla o Microsoft (aquí `subscribe()` no contestó), Safari, Firefox ni Edge. El aviso se entregó con la herramienta de pruebas de Chromium.

---

## 12. Fuentes

Leídas el 23 de diciembre de 2026.

- **iPhone y Mac:** [notificaciones web en iOS 16.4](https://webkit.org/blog/13878/web-push-for-web-apps-on-ios-and-ipados/) (app en la pantalla de inicio, permiso tras un toque, se ve en la pantalla bloqueada) · [en Mac](https://webkit.org/blog/12945/meet-web-push/) (con Safari cerrado; si no se enseña, se retira el permiso) · [formato declarativo](https://webkit.org/blog/16535/meet-declarative-web-push/) · [cómo se envía](https://developer.apple.com/documentation/usernotifications/sending-web-push-notifications-in-web-apps-and-browsers) (servidores, sin cuenta de desarrollador, la firma no más de una vez por hora) · [datos separados de Safari](https://webkit.org/tracking-prevention/) · [Agregar a Inicio](https://support.apple.com/es-mx/guide/iphone/iphea86e5236/ios) · [Mostrar previsualizaciones](https://support.apple.com/guide/iphone/change-notification-settings-iph7c3d96bab/ios)
- **Android y Chrome:** [prioridad de los mensajes](https://firebase.google.com/docs/cloud-messaging/android/message-priority) · [preguntas frecuentes](https://web.dev/articles/push-notifications-faq) (Android despierta al navegador; en computadora tiene que seguir abierto) · [sin proyecto de Firebase](https://developer.chrome.com/blog/web-push-interop-wins) · [Chrome retira permisos solo](https://blog.google/chromium/automatic-notification-permission) · [ocultar contenido al bloquear](https://support.google.com/android/answer/9079661)
- **Mozilla y Microsoft:** [errores de autopush](https://mozilla-services.github.io/autopush-rs/errors.html) · [servidores de WNS](https://learn.microsoft.com/en-us/windows/apps/design/shell/tiles-and-notifications/windows-push-notification-services--wns--overview)
- **Estándares:** [Push API](https://www.w3.org/TR/push-api/) · [RFC 8030](https://www.rfc-editor.org/rfc/rfc8030) · [RFC 8291](https://www.rfc-editor.org/rfc/rfc8291) · [RFC 8292](https://www.rfc-editor.org/rfc/rfc8292)
- **Correo y acceso:** [cuotas de Resend](https://resend.com/docs/knowledge-base/account-quotas-and-limits) · [precios](https://resend.com/pricing) · [qué trae el token de Firebase](https://firebase.google.com/docs/reference/admin/node/firebase-admin.auth.decodedidtoken)

---

## 13. Impacto en el plan

Sólo si Calvin aprueba: las frases de la tabla del ADR-025 §1; 01 (US-45); 03 (tres tablas, una columna y sus purgas); 08 y `docs/legal/`; las cuatro tareas en 04 §8; los índices de specs y de ADR; B21 y B22. T-4.40 se construye como está aprobada: T-4.60 cambia después su limpieza.

---

## 14. Lecturas que Calvin aprueba al fusionar

Lo que decidí sin preguntarte. Si algo no te gusta, dilo.

1. **Le avisa sólo al dueño**, no al gerente ni al capitán, en todos sus restaurantes y en 5 aparatos como máximo.
2. **Los tiempos siguen igual:** 10 minutos para dar por olvidada una comanda y una revisión cada 5.
3. **Una comanda avisada no vuelve a sonar.** Sólo se repite si ningún teléfono confirmó y el correo no se pudo mandar.
4. **Una computadora o una tablet reciben, pero no callan al teléfono ni al correo.** Podrían ser las del local.
5. **Con el teléfono apagado, el correo llega 5 minutos después que hoy.**
6. **Un correo sin comprobar no recibe nada**, tampoco el de baja de la Spec 006, que hoy lo mandaría.
7. **«No es para mí» vale para ese restaurante, 90 días.** Con tres rechazos de restaurantes distintos, a ese correo ya no se le piden comprobaciones.
8. **Si se vence la sesión, los avisos siguen.** Sólo se apagan con «Salir», con «Quitar» o al entrar otra cuenta.
9. **Se sugiere instalar el panel también en Android.**
