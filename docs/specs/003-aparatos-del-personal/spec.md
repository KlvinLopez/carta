# Spec 003 — Aparatos autorizados del personal

**Fecha:** 2026-12-13 · **Estado:** aprobada (Calvin, 13-dic-2026) · **Pedida por:** Calvin (7 de diciembre: «que la página del personal sólo se vea desde un dispositivo autenticado o prevalidado»; 13 de diciembre: «sí, haz la especificación») · **Historia:** US-41 (nueva)

---

## 0. En una página

**Qué pide Calvin.** Hoy cualquiera que abra la entrada del personal de un restaurante ve los nombres del equipo y el teclado de PIN. Con esta spec, esa entrada sólo se abre en los teléfonos y tablets que el dueño autorizó desde su panel. El PIN se queda, para saber quién es quién en una tablet compartida.

**Decidido (por Calvin o por documentos vigentes):**
- Quien autoriza es el dueño, es decir, el `propietario` (Spec 001, «Quién es «el dueño»», decisión del 7 de diciembre). El gerente, el capitán y el mesero no autorizan aparatos en la v1.
- No hace falta tecnología nueva: PostgreSQL, una cookie del propio sitio y el panel que ya existe.
- El comensal no cambia en nada, y el dueño sigue operando desde su panel con su cuenta (T-3.7) sin autorizar ningún aparato.

**Decidido por Calvin el 13 de diciembre (las cinco preguntas de §8):**
1. Entra **antes del primer restaurante real**.
2. El aparato muestra un código y el dueño lo aprueba en su panel.
3. La autorización vence tras **3 días sin usarse** (AC-41.11).
4. Al activarse, las sesiones del personal abiertas dejan de servir (AC-41.3).
5. Un aparato está autorizado en un solo restaurante a la vez (AC-41.12).

**Tamaño (estimación, sin medir):** un ADR (que enmienda el punto 5 del ADR-013) y tres tareas: servidor 🔴 en Opus, pantalla del panel y pantalla del personal. La parte que más cuesta es comprobar el aparato en **cada** ruta del personal, no sólo en la entrada.

**Chocaba con dos documentos vigentes.** 01 §4 ponía «Dispositivos autorizados (P16)» en la v2 y el ADR-013 punto 5 decía «sin dispositivos autorizados». Con la aprobación, el [ADR-019](../../mvp/adr/ADR-019-aparatos-del-personal.md) los enmienda y 01 §4 y §6 ya están al día.

---

## 1. Problema

La entrada del personal vive en `/staff/<slug>`, y el `slug` es el mismo del menú público, así que cualquiera que haya visto el menú de La Ceiba puede adivinarla. Hoy esa página enseña, a quien sea, la lista de nombres del personal activo y el teclado de PIN (AC-26.1).

**Ejemplo.** Viernes 21:00 en La Ceiba. Un comensal molesto, o un exmesero, abre la página desde su casa y teclea mal el PIN de Marisol cinco veces. El bloqueo progresivo que puso T-3.4 para frenar a quien adivina PINs (04 §11, fila de T-3.4: desde el 5.º fallo seguido, con tope de 30 min [supuesto de T-3.4]) la deja sin poder entrar en pleno servicio. Nadie del piso puede quitárselo: el bloqueo es de la persona, y sólo el dueño lo limpia cambiándole el PIN (`app/services/personal.py`, T-1.6).

**Además:**
- **Los nombres del equipo quedan a la vista de cualquiera.** No son datos sensibles, pero no tienen por qué ser públicos.
- **Un PIN que se filtró sirve desde cualquier lugar** hasta que el dueño da de baja a la persona o le cambia el PIN.
- **Una cookie del personal robada** sirve 12 h desde cualquier aparato (AC-26.3).

---

## 2. Resultado esperado

- **Para el dueño:** decide qué aparatos pueden operar su piso. Autoriza uno en menos de un minuto [supuesto: se mide en el ensayo] y lo da de baja desde el panel si se pierde o si alguien se va.
- **Para el personal:** en un aparato autorizado todo sigue como hoy, con nombres y PIN.
- **Para cualquiera fuera del restaurante:** ve un aviso neutro, sin nombres, sin teclado y sin forma de bloquearle el PIN a nadie.

**Señales para el piloto (T-4.6, T-4.7):**
- **Cero intentos de PIN** desde aparatos no autorizados. No pueden llegar al teclado.
- **Cero bloqueos** de una persona por fallos que no tecleó nadie del restaurante. Se cuentan en los logs de staging y del piloto.
- **Cuánto tarda el dueño en autorizar un aparato**, medido en el ensayo con un cronómetro.

---

## 3. Historia

> **US-41** — Como dueño, quiero que la entrada del personal sólo se abra en los teléfonos y tablets que yo autoricé, para que nadie de fuera vea los nombres de mi equipo ni pueda bloquearles el PIN a mitad del servicio.

Glosario:
- **Aparato.** Un navegador concreto en un teléfono o una tablet. Si se borran sus datos de navegación, para Carta deja de ser el mismo aparato.
- **Autorizar.** El dueño reconoce ese aparato desde su panel y le pone un nombre, como «Tablet de la barra» o «Teléfono de Marisol».

---

## 4. Criterios de aceptación (EARS)

Siguen el flujo que eligió Calvin ([ACLARAR-2]): el aparato muestra un código y el dueño lo aprueba. «Usar» un aparato es cualquier petición del personal desde él: abrir la entrada, teclear un PIN o cualquier acción.

- **AC-41.1** — CUANDO un aparato no autorizado abra la entrada del personal de un restaurante, EL sistema DEBERÁ mostrarle un aviso neutro con un código de autorización (y su QR) que vence a los 10 minutos [supuesto: el mismo plazo de una solicitud de entrada, AC-33.4], sin mostrar nombres del personal ni el teclado de PIN.
- **AC-41.2** — CUANDO el dueño escriba ese código en su panel (o escanee su QR) y le ponga un nombre, EL sistema DEBERÁ autorizar ese aparato para su restaurante y el aparato DEBERÁ pasar solo a la lista de nombres y el teclado de PIN, sin volver a escanear nada.
- **AC-41.3** — MIENTRAS un aparato no esté autorizado para un restaurante, EL sistema NO DEBERÁ entregarle la lista de nombres, aceptar un PIN ni atender ninguna acción ni línea de avisos del personal de ese restaurante, aunque presente una sesión de personal válida.
- **AC-41.4** — MIENTRAS un aparato esté autorizado, EL sistema DEBERÁ mostrar la entrada del personal como hoy (US-26), y el PIN DEBERÁ seguir diciendo quién actúa en una tablet compartida (AC-39.4).
- **AC-41.5** — CUANDO el dueño dé de baja un aparato, EL sistema DEBERÁ sacar de él a quien esté dentro en su siguiente petición, aviso o latido, y volver a mostrarle el aviso de AC-41.1. Lo que se hizo antes desde ese aparato conserva su autor.
- **AC-41.6** — EL sistema DEBERÁ mostrar al dueño sus aparatos autorizados con su nombre, cuándo se autorizaron, cuándo se usaron por última vez, quién entró por última vez y cuándo vencen si no se usan (AC-41.11), y DEBERÁ permitirle renombrarlos y darlos de baja. La baja conserva el registro (regla dura 9).
- **AC-41.7** — SI un código de autorización ya venció o ya se usó, ENTONCES EL sistema DEBERÁ rechazarlo con un mensaje que no diga cuál de las dos cosas pasó, y el aparato DEBERÁ poder pedir un código nuevo.
- **AC-41.8** — EL sistema DEBERÁ limitar los códigos pendientes por restaurante (10 [supuesto]) y los aparatos autorizados por restaurante (20 [supuesto]). Pasado el tope, no crea más y se lo dice a quien lo intenta: al aparato, que hable con el dueño, y al dueño, que dé de baja alguno.
- **AC-41.9** — SI un aparato autorizado para un restaurante abre la entrada del personal de otro, ENTONCES EL sistema DEBERÁ tratarlo como no autorizado en ese otro (AC-41.1).
- **AC-41.10** — SOLAMENTE el dueño (el `propietario`) DEBERÁ poder autorizar, renombrar y dar de baja aparatos. Para cualquier otra persona, esas acciones no existen (el 404 de siempre, ADR-013).
- **AC-41.11** — CUANDO un aparato autorizado pase 3 días sin usarse, EL sistema DEBERÁ retirarle la autorización y mostrarle el aviso de AC-41.1; el dueño lo autoriza de nuevo. *Decisión de Calvin del 13 de diciembre de 2026.*
- **AC-41.12** — CUANDO el dueño de un restaurante autorice un aparato que ya estaba autorizado en otro, EL sistema DEBERÁ retirarle la autorización del primero: un aparato está autorizado en un solo restaurante a la vez. *Decisión de Calvin del 13 de diciembre de 2026.*
- **AC-41.13** — CUANDO un aparato se dé de baja, venza o se autorice en otro restaurante, EL sistema DEBERÁ invalidar para siempre las sesiones de persona emitidas con esa autorización: si el aparato se vuelve a autorizar, se pide el PIN otra vez. *Enmienda del ADR-019 del 16 de diciembre de 2026 (decisión de Calvin; T-4.15).*
- **AC-41.14** — EL sistema DEBERÁ permitir que el panel del dueño use la cámara del teléfono para leer el QR de un aparato (AC-41.2), y NO DEBERÁ permitir la cámara, el micrófono ni la ubicación en ninguna otra área (comensal y personal) ni en las respuestas de la API. *Enmienda del 17 de diciembre de 2026 pedida por Calvin (T-4.17; 02 §12): la política de permisos de T-0.6 bloqueaba la cámara también en el panel.*
- **AC-41.15** — CUANDO el dueño toque «Usar este teléfono» en su panel, EL sistema DEBERÁ abrir la app del personal en ese mismo teléfono, preguntar ahí si se usa con el personal de ese restaurante y, si dice que sí, autorizarlo sin escribir ningún código; el PIN se pide igual (AC-41.4). *Enmienda del 23 de diciembre de 2026 (decisión de Calvin, B7 y B26; T-4.64).*
- **AC-41.16** — EL permiso de AC-41.15 DEBERÁ nacer sólo de la sesión abierta del dueño, servir una vez y durante dos minutos [supuesto], y NO DEBERÁ quedar en claro en la base, en ningún registro ni en el historial del navegador. *Enmienda del 23 de diciembre de 2026 (B26; T-4.64).*
- **AC-41.17** — SI ese teléfono ya estaba autorizado en otro restaurante, ENTONCES la pregunta DEBERÁ decir que dejará de estarlo ahí (AC-41.12), y NO DEBERÁ cambiar nada hasta que la persona conteste. *Enmienda del 23 de diciembre de 2026 (B26; T-4.64).*

---

## 5. Escenarios (uno por criterio)

- **AC-41.1** · Dado La Ceiba con dos tablets autorizadas · Cuando alguien abre `/staff/la-ceiba` en su teléfono · Entonces ve «Este aparato no está autorizado. Pídele al dueño que lo autorice con este código» y un código; no ve a Marisol ni a Ernesto en ninguna parte.
- **AC-41.2** · Dado el teléfono nuevo de Marisol mostrando su código · Cuando Doña Lupe lo escribe en su panel y lo llama «Teléfono de Marisol» · Entonces, sin tocar nada más, el teléfono pasa a la lista de nombres.
- **AC-41.3** · Dado un exmesero con una cookie del personal de hace dos horas, en un aparato no autorizado · Cuando pide las mesas de La Ceiba · Entonces no recibe nada y su aparato muestra el aviso de AC-41.1; desde ese aparato, cinco PIN incorrectos de Marisol no la bloquean.
- **AC-41.4** · Dado la tablet de la barra autorizada · Cuando Ernesto entra con su PIN y luego Marisol con el suyo («cambiar de persona») · Entonces cada acción queda a nombre de quien la hizo, como hoy.
- **AC-41.5** · Dado que a Marisol le roban el teléfono con su sesión abierta · Cuando Doña Lupe da de baja «Teléfono de Marisol» · Entonces ese teléfono deja de ver las mesas en su siguiente petición o latido, y la comanda que Marisol atendió a las 21:10 sigue diciendo «atendió Marisol».
- **AC-41.6** · Dado tres aparatos autorizados · Cuando Doña Lupe abre su lista · Entonces ve «Tablet de la barra · autorizado el 2 de enero · usado hace 3 min · Ernesto», y puede renombrarla o darla de baja.
- **AC-41.7** · Dado un código de las 20:40 · Cuando Doña Lupe lo escribe a las 20:55 · Entonces ve «Ese código ya no sirve; pide uno nuevo en el aparato», y el aparato ofrece uno nuevo.
- **AC-41.8** · Dado 10 códigos pendientes de La Ceiba · Cuando un undécimo aparato abre la entrada · Entonces ve «Habla con el dueño del restaurante» sin código nuevo; con 20 aparatos autorizados, el panel le pide a Doña Lupe dar de baja uno antes de autorizar otro.
- **AC-41.9** · Dado la tablet de La Ceiba autorizada · Cuando alguien abre en ella la entrada del personal de otro restaurante · Entonces ve el aviso de AC-41.1 de ese restaurante.
- **AC-41.10** · Dado Ernesto (capitán) y un gerente con cuenta en el panel · Cuando intentan autorizar un aparato · Entonces la acción no existe para ellos.
- **AC-41.11** · Dado «Tablet de la terraza», usada por última vez el domingo a las 23:00 · Cuando alguien la abre el jueves a las 12:00 · Entonces ve el aviso de AC-41.1 con un código nuevo, y en el panel de Doña Lupe ya no está entre los autorizados.
- **AC-41.12** · Dado el teléfono de Luis autorizado en La Ceiba · Cuando el dueño de otro restaurante lo autoriza en el suyo · Entonces Luis ya no entra a La Ceiba desde ese teléfono y Doña Lupe deja de verlo entre sus aparatos.
- **AC-41.13** · Dado Luis dentro de la app en la tablet de la barra · Cuando Doña Lupe la da de baja y la vuelve a autorizar a los 5 minutos · Entonces la tablet pide a Luis su PIN otra vez.
- **AC-41.14** · Dado Doña Lupe en su panel desde Chrome en Android, en Personal → Aparatos autorizados · Cuando toca «Escanear el QR con la cámara» · Entonces el teléfono le pide permiso para la cámara y lee el código; en la pantalla de una mesa (`/m/…`) y en la entrada del personal (`/staff/…`), la cámara sigue bloqueada.
- **AC-41.15** · Dado Doña Lupe en su panel, desde su propio teléfono · Cuando toca «Usar este teléfono» y después «Sí, usarlo» · Entonces ve la lista de nombres y el teclado de PIN, sin haber escrito ningún código, y su panel lista ese teléfono.
- **AC-41.16** · Dado ese enlace ya usado, o abierto a los tres minutos · Cuando alguien lo abre · Entonces ve el aviso de siempre con su código (AC-41.1), y no se autoriza nada.
- **AC-41.17** · Dado el teléfono de Marisol, autorizado en La Ceiba · Cuando abre un enlace que le mandó el dueño de otro restaurante · Entonces lee «Este teléfono dejará de servir en La Ceiba»; si toca «No», sigue como estaba.

---

## 6. Lo que protege y lo que no

- **Protege** contra quien no está en el restaurante: no ve nombres, no puede probar PINs y no puede bloquear a nadie. Una cookie de personal robada no sirve fuera de un aparato autorizado. Un PIN filtrado sólo sirve en un aparato del restaurante.
- **No protege** contra quien tiene en la mano un aparato autorizado: un exmesero que se queda con la tablet de la barra entra con cualquier PIN que conozca. Por eso la baja (AC-41.5) existe y el dueño ve el último uso y quién entró (AC-41.6).
- **No protege** contra un dueño engañado que aprueba el código de un desconocido («soy el mesero nuevo»). El código sólo lo ve quien tiene el aparato delante, así que aprobar exige estar junto a él o que alguien le dicte el código. La pantalla del panel lo dice al aprobar [la redacción se decide en la tarea].
- **El teléfono del propio dueño se autoriza sin código (AC-41.15), y ese enlace vale para quien lo abra primero.** Si el dueño lo reenvía, autoriza el teléfono de otra persona: por eso sirve una vez y dos minutos, y el aparato sale en su lista. Quien tenga su teléfono desbloqueado con el panel abierto puede hacerlo; hoy ya puede, con el código. Alguien con su propio restaurante puede mandarle el suyo a un mesero para que pierda la autorización: por eso la pregunta lo dice (AC-41.17), enseña la dirección de ese restaurante además de su nombre, que no es único, y pide contestar que no a quien le mandaron el enlace.
- **Si la respuesta de «Sí, usarlo» se pierde, un teléfono que servía en otro restaurante puede quedar fuera de los dos:** Carta ya retiró la autorización de antes y la nueva iba en esa respuesta, que no se repite. La pantalla lo dice («Puede que este teléfono ya no sirva en La Ceiba») y manda a pedir otro enlace; en La Ceiba, su dueño lo vuelve a autorizar.
- **Con 3 días sin uso, un aparato que sólo se usa los fines de semana vence cada semana** (de lunes a jueves pasan 4 días). El dueño lo vuelve a autorizar en menos de un minuto; es el precio de que una tablet olvidada no quede abierta.
- **El bloqueo progresivo del PIN se queda como está.** Con esta spec sólo se puede disparar desde un aparato autorizado, es decir, desde dentro del restaurante.

---

## 7. Fuera de alcance

- **Aparatos ligados a una persona.** El prototipo P16 separa «Del restaurante» de «Personales de meseros» y deja un aparato personal activo por mesero. En la v1 cualquier persona del personal entra con su PIN en cualquier aparato autorizado.
- **«Bloquear y reactivar»** un aparato, como en P16. En la v1 la baja es definitiva; para volver a usarlo se autoriza de nuevo.
- **Que el capitán autorice aparatos**, como en la pantalla C05 del prototipo (pantallas propias del capitán: fuera de la v1, CLAUDE.md «Qué NO construir»).
- **El perfil portable del mesero y las invitaciones por QR (P19, P20).** Siguen en la v3 (01 §4). Autorizar un aparato no crea cuenta ni perfil de nadie.
- **Huella del aparato** (modelo, sistema, IP fija). Para Carta, el aparato es su cookie. Quien la borra tiene que pedir otra autorización.
- **Avisar al dueño** de que un aparato pide autorización. El dueño está junto al aparato cuando lo autoriza.
- **Cambiar el comensal o el panel del dueño.** El panel sigue entrando con su cuenta de Google o por correo.

---

## 8. Preguntas que Calvin decidió el 13 de diciembre

Se conservan con su recomendación para que se vea por qué; cada una lleva su decisión.

- **[ACLARAR-1] ¿Antes del primer restaurante real o en la v2?**
  - *Escenario:* el piloto abre con la entrada como hoy, y un comensal le bloquea el PIN a Marisol en su primer viernes.
  - *Recomendación:* antes del piloto. El costo estimado son tres tareas, y el bloqueo a propósito es fácil de hacer y difícil de explicar a un restaurante nuevo.
  - *Si es v2:* hasta entonces, mitigar con lo que ya existe. El dueño cambia el PIN, lo que limpia el bloqueo (`personal.py`, T-1.6), y se baja el tope del bloqueo (cifra de T-3.4, supuesto).
  - **Decidido: antes del primer restaurante real.**

- **[ACLARAR-2] ¿Quién da el primer paso?**
  - *(a)* El dueño genera en su panel un enlace o QR de un solo uso, y el aparato lo abre.
  - *(b)* El aparato muestra un código o QR, y el dueño lo aprueba en su panel.
  - *Recomendación: (b).* En el iPhone, una app añadida a la pantalla de inicio guarda sus cookies aparte de Safari [dato por conseguir: comprobarlo en el iPhone de Calvin con la PWA de staging]. Con (a), el QR se abre en Safari y la app de la pantalla de inicio seguiría sin autorizar. Con (b), el código lo pide la misma app que se va a usar. Además, en (b) el dueño aprueba lo que tiene delante.
  - *Costo de (b):* el aparato tiene que enterarse de que ya lo aprobaron. Pregunta cada 5 s sólo mientras la pantalla se ve, como la espera de una solicitud (ADR-018, punto 10).
  - **Decidido: (b).**

- **[ACLARAR-3] ¿La autorización vence?**
  - *Escenario:* una tablet vieja olvidada en un cajón sigue autorizada.
  - *Recomendación:* vence tras 60 días sin usarse [supuesto, sin dato: cuántos días pasa un aparato sin uso en un restaurante que abre de martes a domingo]. Mientras se use, no vence.
  - *Dato por conseguir:* días sin uso por aparato en el piloto (AC-41.6 ya guarda el último uso).
  - **Decidido: vence tras 3 días sin usarse** (AC-41.11). Es decisión de producto de Calvin, no una cifra medida; la consecuencia está en §6.

- **[ACLARAR-4] Al activarse, ¿qué pasa con las sesiones del personal ya abiertas?**
  - *Recomendación:* se cierran. El dueño autoriza sus aparatos y el personal vuelve a entrar con su PIN. No hay restaurantes reales todavía, así que el costo es sólo de staging.
  - *Alternativa:* conservarlas hasta que venzan sus 12 h. Durante ese tiempo una cookie robada seguiría sirviendo.
  - **Decidido: se cierran.** Lo cumple AC-41.3: ninguna sesión del personal sirve sin un aparato autorizado.

- **[ACLARAR-5] ¿Un aparato en dos restaurantes a la vez?**
  - *Escenario:* un mesero que trabaja en dos restaurantes con Carta usa su teléfono en los dos.
  - *Recomendación:* no en la v1. Autorizarlo en el segundo reemplaza la autorización del primero, y el dueño del primero lo ve como «sin uso» en su lista. Es raro antes de tener varios restaurantes, y guardar una sola autorización por aparato es más simple de probar.
  - **Decidido: un solo restaurante a la vez** (AC-41.12).

---

## 9. Impacto en el plan

Ya aplicado el 13 de diciembre: [ADR-019](../../mvp/adr/ADR-019-aparatos-del-personal.md), 01 §4 y §6, y las tareas T-3.27 a T-3.29 en 04 §7. Lo de abajo es la propuesta tal como se escribió.

**ADR-019 «Aparatos autorizados del personal».** Va antes de las tareas, porque revierte una decisión aceptada. Enmienda:
- el ADR-013, punto 5 («sin dispositivos autorizados»);
- 01 §4: P16 pasa de la v2 a la v1, simplificada (§7 de esta spec).

Fija qué es la credencial del aparato y cómo convive con la cookie `carta_personal`. La credencial del aparato es una cookie `HttpOnly; Secure; SameSite=Strict` del propio sitio, de vida larga y revocable en la base. Fija también cómo se comprueba en cada ruta de `/op`, incluidas `/op/personal/{slug}`, `/op/entrar` y `/op/eventos`. Recoge las consecuencias:
- el riesgo de §6;
- un aparato que borra sus datos pierde la autorización;
- la tablet compartida, el caso más común, se autoriza una sola vez.

**Toca 02 y 03:**
- 02 §5.2: la audiencia del personal tendrá dos credenciales.
- 02 §12: seguridad.
- 03 §2: tablas nuevas para los aparatos y sus códigos pendientes. Se escriben con `/migracion`.
- 03 §7: retención de los códigos vencidos.

**Tareas** (en la fase 3, porque entran antes del piloto):

- **🔴 T-3.27 — Aparatos autorizados: servidor**
  - **Carril:** A (migración, rutas del panel en `app/api/admin/`) y G (credencial y comprobación en `app/core/seguridad.py` parte personal y `app/api/operacion/`).
  - **Depende de:** T-3.11 (comparte el carril G).
  - **Modelo:** Opus, porque es autenticación.
  - **Criterios:** AC-41.1–AC-41.12.
  - **Verificar:**
    - una prueba parametrizada sobre **todas** las rutas de `/op`: sin aparato autorizado, nada responde con datos del restaurante;
    - un aparato dado de baja corta la línea en su siguiente aviso o latido;
    - un aparato de otro restaurante recibe el aviso neutro;
    - los topes de AC-41.8;
    - el dueño autoriza y nadie más (en la parametrización de permisos de T-3.13);
    - un aparato vence tras 3 días sin usarse (reloj simulado) y autorizarlo en otro restaurante le quita el primero;
    - con dos conexiones reales, aprobar un código dos veces a la vez deja un solo aparato.
  - **Además:** amplía `deploy/rollback/v0.1.0.sql` y su prueba si toca un CHECK o un estado (regla de T-3.22).

- **T-3.28 — Aparatos en el panel del dueño**
  - **Carril:** C (`frontend/src/admin/personal/`).
  - **Depende de:** T-3.27 (contrato).
  - **Modelo:** Sonnet.
  - **Criterios:** AC-41.2, AC-41.6, AC-41.7, AC-41.8, AC-41.10.
  - **Qué hace:** aprobar con el código o con el QR desde la cámara del teléfono del dueño, la lista, renombrar y dar de baja con confirmación.
  - **Verificar:** mocks validados con Ajv y capturas sin scroll horizontal y con controles de 44 px o más.

- **T-3.29 — Aparato no autorizado en la app del personal**
  - **Carril:** H (`frontend/src/personal/`).
  - **Depende de:** T-3.27 (contrato).
  - **Modelo:** Sonnet.
  - **Criterios:** AC-41.1, AC-41.3, AC-41.4, AC-41.5, AC-41.9.
  - **Qué hace:** el aviso con el código y su QR, la espera que pregunta sólo con la pantalla visible, el paso solo a la lista de nombres y la vuelta al aviso tras una baja.
  - **Verificar:** una prueba con reloj falso (con la pestaña oculta no sale ninguna petición) y una pasada en Chromium contra uvicorn con dos workers: autorizar desde el panel y ver la lista en el otro aparato.

**Ensayo (T-4.7):** se añade un paso: el dueño autoriza la tablet del restaurante y el teléfono de un mesero, con el tiempo cronometrado y la comprobación de [ACLARAR-2] en un iPhone con la app en la pantalla de inicio.

---

## 10. Lecturas que Calvin aprobó (13 de diciembre)

Las cinco respuestas de §8 y, además:

1. El dueño es el único que autoriza (AC-41.10), y lo hace desde su panel, no desde la app del personal.
2. La comprobación del aparato vale para **toda** acción del personal, no sólo para la pantalla de entrada (AC-41.3). Si no, una cookie robada seguiría sirviendo 12 h desde cualquier lugar.
3. La baja es definitiva y conserva el registro: no hay «bloquear y reactivar» (§7).
4. El PIN no cambia de forma ni de reglas (US-26). Sólo deja de estar al alcance de quien no tiene un aparato del restaurante.
5. Las cifras marcadas [supuesto] (10 min, 10 pendientes, 20 aparatos) se revisan con los datos del piloto. Los 3 días son decisión de Calvin.
