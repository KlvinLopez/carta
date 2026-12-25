# Spec 009 — Los ingredientes del platillo

**Fecha:** 2026-12-25 · **Estado:** borrador · **Pedida por:** Calvin (tarjeta E1, aceptada el 12 de noviembre de 2026 «como alcance por especificar») · **Historia:** US-47 (nueva) · **ADR:** no pide ninguno

---

## 0. En una página

Pediste que el detalle del platillo enseñe sus ingredientes. Se puede, y es barato. Lo delicado es otra cosa: **una lista corta se lee como si fuera completa.** Quien tiene alergia al trigo lee «almendra, cacahuate, chocolate», no ve trigo y pide el mole.

Al revisarlo salió algo que ya pasa hoy. En la carta de prueba de La Ceiba, **5 de 22 platillos nombran algo que puede dar alergia y no lo tienen marcado** (medido el 25 de diciembre, ver «Qué se comprobó»). La sopa de tortilla dice «queso panela, crema» y no tiene marcados lácteos: quien filtra lácteos la sigue viendo. Por eso la spec tiene dos partes.

| Parte | Qué cambia para el comensal | Qué cambia para el dueño |
|---|---|---|
| **1. Lo escrito y lo marcado coinciden** | «Contiene: Huevo» deja de parecer la lista completa, y el filtro avisa que otros platillos pueden llevarlo | Si escribe «queso», el panel marca Lácteos solo y se lo dice. También le enseña los platillos que ya publicó así |
| **2. «¿Qué lleva?»** | En el detalle: «Algo de lo que lleva: almendra, cacahuate, chocolate. No es todo.» | Un renglón opcional en cada platillo |

**Así se vería el mole:**

> **Mole negro de Oaxaca** · $385.00
> Pierna de pato confitada, arroz blanco, plátano macho
> **Algo de lo que lleva:** almendra, cacahuate, ajonjolí, chocolate. No es todo.
> **Contiene:** Cacahuate, Nueces y frutos secos, Ajonjolí. De los demás alérgenos el restaurante no dijo nada: pregunta.

**Decidido aquí** (lo apruebas al final, en «Lecturas»):
- La parte 2 nunca entra sin la parte 1.
- Los filtros siguen usando sólo lo marcado como alérgeno, y siguen sin salir del teléfono.
- Nada lo escribe un modelo. Lo escribe el dueño, y un platillo sin ese dato se ve como hoy.

**Lo que decides tú:** cuándo entra cada parte (1), qué ve quien filtra cuando algo está escrito y sin marcar (2), si el mesero también lo ve (3) y si el PDF debe llenar el renglón (4). Van en «Preguntas abiertas», cada una con mi recomendación.

**Lo que esto no arregla.** Si la carta no dice que el mole lleva cacahuate y el dueño no lo escribe, nadie se entera. Carta sólo ve lo que está escrito. Tampoco sabe si comparten freidora ni si ayer cambió la receta.

**Tamaño:** tres tareas (cuatro con el mesero), dos columnas nuevas en la base y ninguna pantalla nueva. La primera tarea corrige dos fallos de hoy y no necesita que apruebes esta spec.

---

## Problema

Es sábado, 21:00, en La Ceiba. Ana no puede comer nueces. Abre el mole negro y lee «Pierna de pato confitada, arroz blanco, plátano macho» y «El restaurante no declaró alérgenos en este platillo». La almendra del mole no sale en ninguna parte.

En la misma mesa, Beto no puede tomar leche. Pone el filtro de lácteos, y la sopa de tortilla («queso panela, crema») sigue en la lista, porque nadie marcó la casilla.

A los dos les falta lo mismo: que lo que el restaurante sabe del platillo llegue a la pantalla sin prometer de más.

## Resultado esperado

- **En lo ya publicado:** los platillos que nombran un alérgeno sin marcarlo pasan de 5 a 0 en La Ceiba, cada uno con una respuesta del dueño. Se cuenta con la misma lista de palabras.
- **En «¿Qué lleva?»:** se cuenta cuántos platillos lo tienen a los 30 días en el primer restaurante. No hay meta: no tenemos con qué fijarla (ver «Datos por conseguir»).
- No promete mover M1–M5 ni G1.

## Historia

> **US-47** — Como comensal, quiero saber qué lleva un platillo y qué es lo que el restaurante no ha dicho, para descartar lo que no puedo comer y preguntar por lo demás.

## Lo que enseña el prototipo

Son cuatro cosas distintas, y E1 pide sólo la primera.

| Cosa | Pantalla | Qué hay |
|---|---|---|
| **Enseñar qué lleva** | «P02 · Detalle de platillo», `prototipo/js/comensal-core.jsx`; datos en `prototipo/js/shared.jsx` | Dos o tres fichas con emoji bajo la descripción, sin título ni aviso. Mezclan ingredientes («Cacao»), alérgenos («Lácteo») y etiquetas («Vegano») |
| Buscar por ingrediente | «P03», `comensal-flow.jsx` | El buscador dice «Buscar platillos, ingredientes…» |
| Pedirlo sin uno | «P07», `mesero.jsx` | La comanda dice «ALERGIA: … — sin este ingrediente» |
| Tener favoritos | «P18b», `comensal-onboarding.jsx` | Se escogen ingredientes que gustan |

- **El propio prototipo tiene el problema.** Su «Mole Negro de la Casa» dice «32 ingredientes» y enseña tres fichas: chilhuacle, cacao y ajo. Por eso aquí no van fichas sino una frase, y los alérgenos se quedan aparte.
- «Ingredientes» en «Complementos recomendados» (`shared.jsx`) es otra cosa: extras que se sugieren, como tortillas hechas a mano.
- Ninguna pantalla del dueño en el prototipo deja escribir lo que lleva un platillo.

---

## Criterios de aceptación (EARS)

**Parte 1 · Lo escrito y lo marcado coinciden**

- **AC-47.1** — CUANDO un platillo tenga algún alérgeno marcado, EL sistema DEBERÁ decirle al comensal, en la misma frase del detalle, que de los demás alérgenos el restaurante no dijo nada.
- **AC-47.2** — MIENTRAS haya un filtro de alérgeno puesto, EL sistema DEBERÁ decir junto al número de platillos que son los que no lo tienen marcado y que alguno puede llevarlo.
- **AC-47.3** — MIENTRAS haya un filtro de alérgeno puesto, SI un platillo a la vista nombra ese alérgeno en sus textos sin tenerlo marcado, ENTONCES EL sistema DEBERÁ enseñar en su tarjeta la palabra que lo nombra. *(Depende de `[ACLARAR-2]`.)*
- **AC-47.4** — EL sistema DEBERÁ tratar como un mismo alérgeno, en el filtro y en lo que enseña, los distintos nombres con que se haya marcado.
- **AC-47.5** — CUANDO el dueño escriba en el nombre, la descripción o qué lleva un platillo una palabra que nombra un alérgeno sin marcar, EL sistema DEBERÁ marcarlo a la vista antes de guardar, decir por qué palabra y ofrecer «No lo lleva».
- **AC-47.6** — CUANDO el dueño conteste «No lo lleva», EL sistema NO DEBERÁ volver a marcar ni a preguntar por esa misma palabra en ese platillo.
- **AC-47.7** — EL sistema NO DEBERÁ enseñarle al comensal la respuesta «No lo lleva», ni como «sin lácteos» ni de otra forma.
- **AC-47.8** — CUANDO el dueño revise el borrador de su PDF, EL sistema DEBERÁ traer ya marcados los alérgenos que la carta nombra y decir arriba, una sola vez, en cuántos platillos lo hizo.
- **AC-47.9** — MIENTRAS haya platillos publicados que nombran un alérgeno sin marcar ni contestar, EL sistema DEBERÁ enseñarle al dueño cuáles son y con qué palabra, sin cambiar ningún alérgeno publicado hasta que el dueño lo toque.
- **AC-47.10** — CUANDO ya no quede ninguno de esos platillos, EL sistema DEBERÁ decir que sólo revisó lo que está escrito y que falta preguntar en la cocina por lo que la carta no dice.
- **AC-47.11** — SI un platillo queda con el alérgeno Gluten y la etiqueta «Sin gluten» a la vez, ENTONCES EL sistema DEBERÁ pedirle al dueño que escoja una antes de guardar.

**Parte 2 · «¿Qué lleva?»**

- **AC-47.12** — DONDE el dueño haya escrito qué lleva un platillo, EL sistema DEBERÁ enseñarlo en su detalle con las palabras del dueño y separado de los alérgenos.
- **AC-47.13** — EL sistema DEBERÁ decir, al final de ese mismo texto, que no es todo lo que lleva.
- **AC-47.14** — SI el dueño no escribió qué lleva un platillo, ENTONCES EL sistema NO DEBERÁ enseñar en su lugar ningún título, hueco ni aviso.
- **AC-47.15** — EL sistema DEBERÁ dejar que el dueño escriba, cambie y borre qué lleva cada platillo, y NO DEBERÁ pedirlo para guardar ni para publicar.
- **AC-47.16** — CUANDO se importe una carta, EL sistema DEBERÁ dejar vacío qué lleva cada platillo. *(Depende de `[ACLARAR-4]`.)*
- **AC-47.17** — MIENTRAS el teléfono no tenga red y conserve el menú, EL sistema DEBERÁ enseñar qué lleva un platillo igual que con red.
- **AC-47.18** — CUANDO el propietario descargue su carta, EL sistema DEBERÁ incluir qué lleva cada platillo. *(Amplía AC-44.23.)*

**Parte 3 · El mesero** *(sólo si contestas que sí a `[ACLARAR-3]`)*

- **AC-47.19** — CUANDO alguien del personal busque un platillo en su app, EL sistema DEBERÁ enseñarle los alérgenos marcados, qué lleva y que pregunte en la cocina antes de contestar por una alergia.

## Escenarios (uno por criterio)

- **AC-47.1** · Dado «Esquites con tuétano» con Huevo marcado · Cuando Ana abre su detalle · Entonces lee «Contiene: Huevo. De los demás alérgenos el restaurante no dijo nada: pregunta.»
- **AC-47.2** · Dado el menú de La Ceiba con lácteos marcados en cuatro de sus 22 platillos · Cuando Beto filtra Lácteos · Entonces ve 18 y lee «18 platillos sin lácteos marcados. Alguno puede llevarlos: pregunta.»
- **AC-47.3** · Dada la «Sopa de tortilla» («queso panela, crema») sin lácteos marcados · Cuando Beto filtra Lácteos · Entonces la sopa sigue en la lista y su tarjeta dice «Dice "queso": pregunta».
- **AC-47.4** · Dado el «Flan de cajeta» marcado con «nueces» por la importación · Cuando alguien filtra «Nueces y frutos secos» · Entonces el flan ya no sale, y el filtro ofrece esa opción una sola vez.
- **AC-47.5** · Dado que Doña Lupe edita los esquites · Cuando escribe «mayonesa» · Entonces aparece Huevo marcado y «Marcamos Huevo porque escribiste "mayonesa"», con «No lo lleva» al lado; si guarda sin tocar nada, se publica con Huevo.
- **AC-47.6** · Dado que contestó «No lo lleva» por «mayonesa» en los esquites (es vegana) · Cuando otro día les cambia el precio · Entonces Huevo no se marca y nadie se lo pregunta; si escribe «alioli», sí.
- **AC-47.7** · Dada esa misma respuesta · Cuando Ana abre los esquites · Entonces no lee «sin huevo» en ninguna parte.
- **AC-47.8** · Dado el PDF de prueba de La Ceiba, donde cinco platillos nombran un alérgeno que el lector no sugirió · Cuando el dueño llega a la revisión · Entonces los cinco ya lo tienen marcado y arriba lee «Marcamos alérgenos en 5 platillos por lo que dice tu carta. Lo que tu carta no dice, no lo sabemos.»
- **AC-47.9** · Dada La Ceiba publicada como hoy · Cuando Doña Lupe abre Menú · Entonces ve los cinco platillos con su palabra; la sopa sigue publicada sin lácteos marcados hasta que ella toca «Marcar».
- **AC-47.10** · Dado que contestó los cinco · Cuando se vacía la lista · Entonces lee «Ya no quedan palabras por revisar. Tu carta no dice todo: pregunta en la cocina por los moles, las salsas y los empanizados.»
- **AC-47.11** · Dado un platillo con la etiqueta «Sin gluten» · Cuando el dueño escribe «harina de trigo» y toca Guardar · Entonces no se guarda y se le pide escoger: lleva gluten, o es sin gluten.
- **AC-47.12** · Dado el mole con «almendra, cacahuate, ajonjolí, chocolate» · Cuando Ana abre su detalle · Entonces lee esas cuatro cosas, en ese orden, arriba de «Contiene».
- **AC-47.13** · Dado el mismo mole · Cuando lee ese renglón completo · Entonces termina en «No es todo.»
- **AC-47.14** · Dada la «Limonada», sin ese dato · Cuando alguien la abre · Entonces su detalle no menciona el dato que falta.
- **AC-47.15** · Dado un platillo nuevo con nombre y precio · Cuando el dueño guarda sin escribir qué lleva · Entonces se guarda y se publica.
- **AC-47.16** · Dado el PDF de prueba de La Ceiba · Cuando termina la importación y el dueño confirma · Entonces los 20 platillos quedan sin ese dato y con la descripción tal como la dice su carta.
- **AC-47.17** · Dado que Ana ya abrió el menú · Cuando se queda sin red y abre el mole · Entonces lee qué lleva.
- **AC-47.18** · Dado el mole con ese dato · Cuando Doña Lupe descarga su carta · Entonces el archivo lo trae en su propia columna.
- **AC-47.19** · Dado que Marisol, mesera, busca «mole» en su app · Cuando lo abre · Entonces ve «Contiene», qué lleva y «Si es por una alergia, pregunta en la cocina antes de contestar.»

---

## Cuando lo escrito y lo marcado no coinciden

| Qué pasó | Quién se da cuenta | Qué ve el comensal mientras tanto |
|---|---|---|
| Escribió «queso» y no marcó Lácteos | El dueño, en ese momento. Si no hace nada, queda marcado | «Contiene: Lácteos» |
| Ya estaba publicado así | El dueño, en su lista | Con el filtro puesto, la palabra en la tarjeta |
| Dijo «No lo lleva» y sí lo llevaba | Nadie en Carta | Con el filtro puesto, la palabra en la tarjeta |
| Marcó Lácteos y no lo escribió | Nadie: no hace falta | «Contiene: Lácteos» |
| Lo lleva, y no está escrito ni marcado | **Nadie** | «De los demás alérgenos el restaurante no dijo nada: pregunta» |

La última fila es el riesgo que queda. La única defensa es que la pantalla no diga más de lo que sabe y que el comensal pregunte.

## Decisiones de diseño y por qué

1. **Marcar primero y preguntar después.** Si el panel sólo preguntara «¿lleva lácteos?», quien tiene prisa contestaría que no. Marcado de entrada, no hacer nada deja el lado seguro: a lo mucho, alguien deja de ver un platillo que sí podía comer. Borrar después la palabra «queso» no quita la marca: la quita el dueño.
2. **Una lista fija de palabras, no un modelo.** Tiene palabras que nombran el alimento (queso, robalo, harina), nunca nombres de platillos (mole, milanesa). De «milanesa» se deduce el pan; de «queso» no se deduce nada, lo dice. La lista conoce excepciones: «leche de coco», «crema de cacahuate» y lo que va tras un «sin». La misma lista la usan el panel y el teléfono.
3. **Una frase, no fichas.** Tres fichas sueltas parecen un resumen oficial del platillo. Una frase puede terminar en «No es todo».
4. **«¿Qué lleva?», no «Ingredientes».** La palabra «Ingredientes» le pide al dueño la receta completa y le promete al comensal una lista completa. La ayuda dice: «Opcional. Lo que siempre lleva y tu descripción no dice, como la almendra del mole. Si no estás seguro de algo, no lo pongas.»
5. **El dato viaja con el menú, no aparte.** Así se ve sin red (AC-47.17). Cuesta 352 bytes comprimidos en una carta de 50 platillos.
6. **«No lo lleva» nunca se publica.** Sería una promesa («sin lácteos») que Carta no puede sostener.

## Qué cambió al atacarlo

Dos agentes recorrieron el diseño a partir de un texto neutro, sin saber qué esperábamos: uno como comensal con cuatro alergias distintas y otro como dueño con prisa y 50 platillos. **Son personas simuladas:** sirven para encontrar huecos, no para medir a nadie.

| Lo que dijeron | Lo que cambió |
|---|---|
| Comensal: marcar un solo alérgeno **empeora** las cosas. Hoy «no declaró alérgenos» la hace preguntar; «Contiene: Huevo» lo leyó como lista completa y pidió algo con queso | Nació AC-47.1, que es lo más importante de la spec |
| Comensal: «16 platillos» con un filtro se lee «16 que puedo comer» | AC-47.2 |
| Comensal: «Lleva, entre otras cosas…» no se lee; se lee el final | La advertencia va al final (AC-47.13) |
| Comensal: el filtro deja pasar en silencio un platillo cuyo texto dice «cacahuate» | AC-47.3 y `[ACLARAR-2]` |
| Dueño: con dos avisos equivocados deja de creerles, y borraría la palabra de la descripción para callarlos | Excepciones en la lista y «No lo lleva» con memoria (AC-47.6) |
| Dueño: al vaciar la lista pensó «alérgenos, listo», con el mole sin nada | AC-47.10 |
| Dueño: 14 avisos en la revisión del PDF no los lee | Uno solo, arriba (AC-47.8) |
| Dueño: en el guacamole pegaría la descripción, y para la salsa comprada, una receta de internet | El renglón cambió de nombre y de ayuda (decisión 4) |
| Los dos: el mesero sabe menos que el comensal | `[ACLARAR-3]` |

## Lente de abuso

| Qué se bloquea o se avisa | Quién puede provocarlo | A quién deja fuera |
|---|---|---|
| Un alérgeno marcado solo (AC-47.5 y AC-47.8) | Quien edita el menú, con cuenta, o el PDF que él mismo subió. Nadie desde fuera | A quien filtra y pierde un platillo que sí podía comer. El dueño lo corrige con un toque |
| La lista de lo publicado (AC-47.9) | Lo mismo | A nadie: espera dentro de Menú, no suena ni tapa la pantalla |
| No guardar con Gluten y «Sin gluten» (AC-47.11) | El dueño | Al dueño, hasta que escoja. No detiene pedidos |
| La palabra en la tarjeta (AC-47.3) | El propio filtro del comensal | A nadie: se calcula en su teléfono y no viaja |

- **Un sábado a las 21:00, sin ataque.** Nadie edita la carta y nada nuevo suena. Lo que sí crece son las preguntas al mesero, porque la pantalla ahora invita a hacerlas; llamar sigue limitado a una vez cada 3 minutos por mesa (T-4.33). Por eso importa `[ACLARAR-3]`.
- **El mismo sábado, con ataque.** Un comensal no puede escribir nada de esto. Quien tenga la cuenta del dueño ya puede hoy desmarcar un alérgeno; esta spec no lo empeora ni lo arregla.
- **Un PDF preparado con mala intención** no puede llenar «¿Qué lleva?» (AC-47.16). Su descripción pasa por la revisión del dueño, como hoy.
- **Texto que quiera ser código:** se pinta como texto, igual que la descripción (AC-43.15 a AC-43.17).

## Fuera de alcance

- **Buscar por ingrediente.** El buscador ya mira la descripción. Con una lista incompleta, «sin resultados» se leería como «ningún platillo lo lleva».
- **Pedirlo sin un ingrediente.** Un botón «sin cacahuate» promete lo que la cocina quizá no puede cumplir. Queda la nota para la cocina.
- **Que la comanda resalte una alergia.** Guardaría un dato de salud en el servidor (regla dura 10).
- **Ingredientes favoritos.** Piden perfil del comensal, que está fuera de la v1.
- **Repasar la carta por alérgeno, con el cocinero al lado** («¿cuáles llevan cacahuate?»). Es lo único que arreglaría el mole que nadie escribió. Es una pantalla nueva y merece su propia spec: la propongo como siguiente paso, no aquí.
- **Freidora compartida, trazas y fecha de última revisión.** Carta no tiene ese dato, y pedirlo es otra conversación con el restaurante.
- **Fichas con emoji** como las del prototipo (decisión 3).

---

## Preguntas abiertas

**[ACLARAR-1] ¿Cuándo entra cada parte?**
La parte 1 marca sola los alérgenos que el texto del platillo ya nombra y hace más honestas las frases del comensal. La parte 2 es un renglón opcional nuevo, «¿Qué lleva?», que escribe el dueño.
*Escenario.* Un martes, Doña Lupe da de alta La Ceiba: sube el PDF, revisa y confirma. Ese día es cuando más atención le pone a su carta. El sábado, Ana filtra lácteos y le sale la sopa de tortilla, que lleva queso.
- **(a) Las dos partes antes del piloto, primero la 1.** El sábado la sopa ya sale marcada. El martes, Doña Lupe encuentra el renglón y puede escribir la almendra del mole.
- **(b) La parte 1 antes del piloto; el renglón, cuando un restaurante lo pida.** La sopa queda bien. La almendra del mole no sale en ninguna parte, y si el renglón llega después, Doña Lupe tendría que volver platillo por platillo.
- **(c) Sólo la parte 1.** Lo mismo que (b), y E1 se cierra sin ingredientes. Quien quiera decir qué lleva algo lo pone en la descripción.

*Recomiendo (a).* La parte 1 corrige algo que hoy puede enfermar a alguien. La 2 es chica una vez hecha la 1, y ya la habías aceptado. En contra: el dueño simulado dijo que llenaría de 6 a 10 platillos de 50 y que a él le sirve poco.

**[ACLARAR-2] ¿Qué ve quien filtra un alérgeno, cuando el platillo lo nombra y no está marcado?**
*Escenario.* Sábado, 21:00. Doña Lupe no ha abierto su lista de pendientes. Beto, que no puede tomar leche, filtra Lácteos. La sopa de tortilla dice «queso panela, crema» y nadie la marcó.
- **(a) Como hoy.** La sopa sale en la lista, igual que las demás. Si Beto escoge por la foto, no se entera.
- **(b) Sale, con la palabra a la vista:** «Dice "queso": pregunta».
- **(c) No sale,** como si estuviera marcada. Beto no la ve, y cree que el filtro lo revisó todo.

*Recomiendo (b).* Le enseña justo lo que sabemos y le recuerda que el filtro no es perfecto. Con (c), la lista se ve más segura de lo que es: los esquites con queso que nadie escribió seguirían ahí.

**[ACLARAR-3] ¿Lo ve también el mesero en su app?**
*Escenario.* Ana llama a Marisol y le pregunta si el mole lleva nueces. Hoy la app de Marisol sólo tiene los nombres de los platillos: va a la cocina o contesta de memoria. Si Ana le enseña su teléfono, Marisol sabe menos que ella.
- **(a) No.** Todo sigue igual y es una tarea menos.
- **(b) Sí.** Marisol busca «mole» donde hoy marca «Agotado» y ve lo mismo que Ana, con «Si es por una alergia, pregunta en la cocina antes de contestar».

*Recomiendo (b).* Todas las frases nuevas mandan a preguntarle al mesero. La guía del Reino Unido recomienda que el personal consulte información escrita ([FSA, párrafo 75](https://www.gov.uk/government/publications/allergen-information-for-non-prepacked-foods-best-practice/allergen-information-for-non-prepacked-foods-best-practice), publicada el 24 de febrero de 2025, leída el 25 de diciembre de 2026). En contra: Marisol puede leer esa lista corta y contestar «pues eso es lo que lleva». Por eso la frase manda a la cocina.

**[ACLARAR-4] ¿Que el PDF llene el renglón «¿Qué lleva?»?**
Es el renglón opcional nuevo de cada platillo. Lo pregunto porque tu respuesta del 12 de noviembre se anotó diciendo que esto «cambia […] la importación» (04 §11).
*Escenario.* Doña Lupe sube su carta. En ella el guacamole dice «Aguacate, chile serrano, totopos de maíz azul», y el mole, «Pierna de pato confitada, arroz blanco, plátano macho».
- **(a) No lo llena.** El guacamole ya dice qué lleva en su descripción, que la importación copia tal cual. El renglón del mole queda vacío hasta que ella lo escriba.
- **(b) Copia lo que la carta diga.** El guacamole diría lo mismo dos veces. El mole diría «pato, arroz, plátano», que no es lo que hace falta saber.
- **(c) Lo propone el modelo.** Pondría cacahuate y almendra en el mole porque los moles suelen llevarlos, no porque éste los lleve.

*Recomiendo (a).* (b) repite y (c) inventa.

## Datos por conseguir

| Dato | Cómo se consigue |
|---|---|
| Si «No es todo.» y «De los demás alérgenos el restaurante no dijo nada» se leen y se entienden | Enseñarle el detalle del mole a cinco personas, una de ellas con alergia, y preguntar «¿lleva trigo?». Si contestan «no», la frase no sirve |
| Cuántos platillos nombran un alérgeno sin marcarlo en cartas reales | Pasar la lista sobre las cartas del piloto. Lo de hoy sale de cartas que escribimos nosotros |
| Cuántas palabras faltan o sobran en la lista | Que la lea alguien de cocina; después, contar los «No lo lleva» del primer restaurante |
| Cuánto tarda un dueño en contestar la lista y en escribir qué lleva un platillo | Cronometrarlo en el alta del primer restaurante, junto con S4 |
| Si la ley mexicana pide algo a un restaurante sobre alérgenos en su menú | Preguntar al abogado junto con T8 (`docs/legal/terminos.md`). No lo encontré confirmado |

## Qué se comprobó, y cómo

Todo el 25 de diciembre de 2026, sobre `2b23e37`, en la máquina de la sesión. Los guiones no se guardaron en el repositorio.

- **Escrito y sin marcar:** una lista de 54 palabras sobre nombre y descripción. En la semilla, 5 de 22 platillos: esquites (mayonesa), sopa de tortilla (queso, crema), pescado zarandeado (robalo), pastel de elote (helado) y churros (cajeta). En los dos PDF de prueba, 9 de 37. Ninguna de estas cartas es de un restaurante real.
- **Sin ningún alérgeno marcado:** 15 de los 22 platillos de la semilla.
- **Descripciones que ya enumeran algo:** 14 de 22 (traen al menos una coma).
- **Tamaño del menú,** con gzip: La Ceiba, 3,140 bytes. Con 50 platillos, 5,047 bytes sin el dato y 5,399 con él en todos (81 letras de promedio, inventadas). Sin comprimir crece 5 KB. Los 50 repiten los 22 de la semilla: una carta real comprime algo menos.
- **Trabajo del dueño con 50 platillos:** obligatorio, ninguno. A la tasa de La Ceiba serían unos 11 por contestar (50 × 5 ÷ 22), un minuto o dos en total [supuesto del dueño simulado]. Escribir qué lleva, de uno a dos minutos cada uno [supuesto suyo]: los 6 a 10 que dijo que llenaría son de 6 a 20 minutos.

**Dos fallos de hoy, encontrados al comprobar.** No dependen de esta spec:
1. **El filtro de nueces no quita las nueces.** La importación sugiere «nueces» y el filtro busca «frutos secos». Con «Nueces y frutos secos» puesto, el flan de cajeta y el chile en nogada siguen en la lista (ejecutado con `cumpleFiltros`).
2. **Un alérgeno a medio escribir se pierde.** En el editor del platillo, si el dueño escribe «cacahuate» y toca Guardar sin tocar «Agregar», el platillo se guarda sin él y nadie lo dice (ejecutado con una prueba de usar y tirar).

---

## Impacto en el plan (propuesta, no decisión)

- **¿ADR?** No. No cambia ninguna decisión tomada.
- **02 (arquitectura):** sin cambios de fondo. El menú conserva su caché de 30 s y su ETag; un cambio del dueño llega como hoy, en ≤ 60 s (AC-04.4).
- **03 (datos):** dos columnas en `platillo`: el texto de qué lleva, opcional, hasta 300 letras, y las palabras ya contestadas con «No lo lleva», una lista vacía por defecto. Sin índice: nadie busca por ellas. Si se aprueban las dos partes juntas, una sola migración. Ocupan unos 5 KB por restaurante de 50 platillos (cálculo: 50 × 100 bytes); un platillo ya ocupa de 1.4 a 1.9 KB ([disco e historial](../../research/2026-11-14-disco-e-historial.md)).
- **Contrato:** qué lleva, opcional en el menú público, el detalle y el platillo del panel. Las palabras contestadas, sólo en el panel. En la app del personal, si contestas que sí a 3, los alérgenos y qué lleva en la búsqueda de platillos.
- **Pestañas abiertas:** un teléfono con la versión anterior ignora el dato. Un panel anterior no lo borra, porque sólo manda lo que cambió.
- **Marcha atrás:** la versión anterior ignora las dos columnas y las filas siguen valiendo. **Trampa:** el borrador guardado de una importación rechaza claves que no conoce. Si el dato entrara ahí, volver a la versión anterior daría un error al abrir esa importación. Por eso la revisión del PDF no guarda los «No lo lleva»: lo que el dueño quite ahí se lo pregunta la lista una vez más.
- **Importación:** no cambian ni las instrucciones del lector ni su costo.
- **Copia sin conexión:** el teléfono ya guarda el menú completo, así que el dato va incluido.
- **Peso de la página:** la lista de 54 palabras pesó 328 bytes comprimida; `presupuesto.mjs` lo vigila.
- **Textos legales:** `docs/legal/terminos.md` (líneas 41, 72 y 114) y `docs/piloto/acuerdo.md` (43 y 88) hablan de alérgenos. Habría que sumar qué lleva el platillo, con el abogado.
- **Criterios que se tocan:** AC-44.23 se amplía con una columna. AC-05.2 y AC-05.3 no cambian: siguen el conteo y el aviso permanente.

### Tareas propuestas (sin número)

**A · Un alérgeno, un nombre, y nada se pierde al guardar.** *Corrige los dos fallos de hoy. No espera a esta spec.*
**Depende de:** nada · **Carril:** frontend (`comensal/menu/filtros.ts`, `admin/alta/EditorChips.tsx`) y las instrucciones del lector del PDF · **Modelo:** Opus `high` · **Criterios:** AC-05.2 y AC-16.1, que ya existen
**Verificar:** con «Nueces y frutos secos» puesto, el flan y el chile en nogada de la semilla no salen, también en las cartas ya cargadas; un alérgeno escrito sin tocar «Agregar» se guarda; las dos pruebas fallan con el código de hoy.
**Marcha atrás:** volver a la versión anterior; no toca la base.

**B · Lo escrito y lo marcado coinciden.**
**Depende de:** A · **Carril:** los dos (una columna, el contrato del panel, el editor, la revisión, el Menú del panel y el menú del comensal) · **Modelo:** Opus `xhigh`: es donde un error enferma a alguien · **Criterios:** AC-47.1 a AC-47.11
**Verificar:** sobre la semilla, la lista del dueño trae exactamente los cinco platillos medidos; «leche de coco», «crema de cacahuate» (sólo Cacahuate) y «sin queso» no marcan lácteos; una sola lista, con sus excepciones, para el panel y el teléfono; recorrido en Chromium y WebKit.
**Marcha atrás:** volver a la versión anterior; la columna se queda sin uso.

**C · «¿Qué lleva?».**
**Depende de:** B, siempre · **Carril:** los dos (una columna, el menú público, el editor, el detalle, el archivo de la carta y la semilla) · **Modelo:** Opus `high` · **Criterios:** AC-47.12 a AC-47.18
**Verificar:** el detalle del mole en Chromium con y sin red; un panel de la versión anterior guarda otro cambio y el dato sigue; el campo nuevo entra en `CAMPOS` de `verificar-textos.mjs`; `presupuesto.mjs` en verde.
**Marcha atrás:** como B.

**D · El mesero lo ve.** *Sólo si contestas que sí a 3.*
**Depende de:** B, y C si entra · **Carril:** los dos (la búsqueda de platillos de `/op`) · **Modelo:** Opus `high` · **Criterios:** AC-47.19
**Verificar:** Marisol busca «mole» y ve lo mismo que el comensal; marcar «Agotado» sigue a un toque.
**Marcha atrás:** como A.

**Al aprobarse,** los AC-47.y entran a `docs/plan/01_Alcance_v1.md` §6; sin eso, `verificar_trazabilidad.py` no los conoce. La línea que ya promete ingredientes en el detalle (01 §3.2) se ajusta a «qué lleva, si el restaurante lo escribió».

---

## Lecturas que Calvin aprueba al fusionar

1. La parte 2 nunca entra sin la parte 1.
2. El panel marca el alérgeno solo y el dueño lo quita, no al revés. En lo ya publicado no cambia nada hasta que el dueño lo toca.
3. La lista tiene palabras de alimentos, no nombres de platillos. «Milanesa» y «mole» no avisan.
4. Se llama «¿Qué lleva?» en el panel y «Algo de lo que lleva» en el teléfono, no «Ingredientes». Es texto libre de hasta 300 letras [supuesto: en 81 cupieron unas seis cosas] y va sin emoji.
5. Sale en el detalle, no en la tarjeta del menú.
6. Un platillo sin ese dato no dice que le falta.
7. «No lo lleva» queda guardado para el dueño y nunca se le enseña al comensal.
8. No se puede guardar un platillo con Gluten y «Sin gluten» a la vez.
9. La tarea A se hace ya, sin esperar tu respuesta: son fallos de lo que ya aprobaste.
