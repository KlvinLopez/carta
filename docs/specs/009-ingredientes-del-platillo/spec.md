# Spec 009 — Los ingredientes del platillo

**Fecha:** 2026-12-25 · **Estado:** borrador · **Pedida por:** Calvin (tarjeta E1, aceptada el 12 de noviembre de 2026 «como alcance por especificar») · **Historia:** US-47 (nueva) · **ADR:** no pide ninguno

---

## 0. En una página

Pediste que el detalle del platillo enseñe sus ingredientes. Se puede, y es barato. Lo delicado es otra cosa: **una lista corta se lee como si fuera completa.** Quien tiene alergia al trigo lee «almendra, cacahuate, ajonjolí, chocolate», no ve trigo y pide el mole.

Al revisarlo salió algo que ya pasa hoy. En la carta de prueba de La Ceiba, **5 de 22 platillos nombran algo que puede dar alergia y no lo tienen marcado** (medido el 25 de diciembre, ver «Qué se comprobó»). La sopa de tortilla dice «queso panela, crema» y no tiene marcados lácteos: quien filtra lácteos la sigue viendo. Por eso la spec tiene dos partes.

| Parte | Qué cambia para el comensal | Qué cambia para el dueño |
|---|---|---|
| **1. Lo escrito y lo marcado coinciden** | «Contiene: Huevo» deja de parecer la lista completa, y el filtro dice que sólo quitó los que el restaurante marcó | Si escribe «queso», el panel marca Lácteos solo y se lo dice. También le enseña los platillos que ya publicó así |
| **2. «¿Qué lleva?»** | En el detalle: «Algo de lo que lleva: almendra, cacahuate, ajonjolí, chocolate. No es todo.» | Un renglón opcional en cada platillo |

**Así se vería el mole:**

> **Mole negro de Oaxaca** · $385.00
> Pierna de pato confitada, arroz blanco, plátano macho
> **Algo de lo que lleva:** almendra, cacahuate, ajonjolí, chocolate. No es todo.
> **Contiene:** Cacahuate, Nueces y frutos secos, Ajonjolí. De los demás alérgenos el restaurante no dijo nada: pregunta.

**Decidido aquí** (lo apruebas al final, en «Lecturas»):
- La parte 2 nunca entra sin la parte 1.
- Los filtros siguen usando sólo lo marcado como alérgeno, y siguen sin salir del teléfono.
- Un platillo sin ese dato se ve como hoy.

**Lo que decides tú:** cuándo entra cada parte (1), qué ve quien filtra cuando algo está escrito y sin marcar (2), si el mesero también lo ve (3) y si el PDF debe llenar el renglón (4). Van en «Preguntas abiertas», cada una con mi recomendación.

**Lo que esto no arregla.** Si la carta no dice que el mole lleva cacahuate y el dueño no lo escribe, nadie se entera. Carta sólo ve lo que está escrito. Tampoco sabe si comparten freidora ni si ayer cambió la receta.

**Tamaño:** dos tareas (tres con el mesero), dos datos nuevos por platillo y ninguna pantalla nueva. Esperan a T-4.76, que corrige aparte dos fallos de hoy: el filtro de nueces no quitaba lo marcado como «nueces», y un alérgeno a medio escribir se perdía al guardar.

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

- **AC-47.1** — CUANDO un platillo tenga algún alérgeno marcado, EL sistema DEBERÁ decirle al comensal, en la tarjeta y en el detalle y junto a lo que contiene, que de los demás alérgenos hay que preguntar.
- **AC-47.2** — MIENTRAS haya un filtro de alérgeno puesto y quede algún platillo, EL sistema DEBERÁ decir junto al número que por esos alérgenos sólo quitó los que el restaurante marcó.
- **AC-47.3** — MIENTRAS haya un filtro de alérgeno puesto, SI un platillo a la vista nombra ese alérgeno (reglas 1 a 4) sin tenerlo marcado, ENTONCES EL sistema DEBERÁ enseñar en su tarjeta la palabra que lo nombra. *(Depende de `[ACLARAR-2]`.)*
- **AC-47.4** — Retirado antes de aprobarse: lo cubre T-4.76. El número no se reutiliza.
- **AC-47.5** — CUANDO el dueño salga de un campo o toque Guardar y el texto del platillo nombre un alérgeno sin marcar ni contestar, EL sistema DEBERÁ marcarlo a la vista, decir por qué palabra y ofrecer «No lo lleva».
- **AC-47.6** — CUANDO el dueño conteste «No lo lleva», EL sistema NO DEBERÁ volver a marcar ni a preguntar por ese alérgeno en ese platillo mientras no cambie el trozo de texto que lo nombra (regla 8).
- **AC-47.7** — EL sistema NO DEBERÁ enseñarle al comensal la respuesta «No lo lleva», ni como «sin lácteos» ni de otra forma.
- **AC-47.8** — CUANDO el dueño revise el borrador de su PDF, EL sistema DEBERÁ traer ya marcados los alérgenos que la carta nombra, también en las variantes, y decir arriba, una sola vez, en cuántos platillos lo hizo.
- **AC-47.9** — MIENTRAS haya platillos publicados que nombran un alérgeno sin marcar ni contestar, o con una contradicción (regla 9), EL sistema DEBERÁ enseñarle al dueño cuáles son y por qué, con una sola pregunta por alérgeno y platillo, sin cambiar nada publicado hasta que el dueño lo toque.
- **AC-47.10** — CUANDO el dueño conteste el último de esos platillos, EL sistema DEBERÁ decir en su lugar, hasta que salga de esa pantalla, que sólo revisó lo que está escrito y que falta preguntar en la cocina por lo que la carta no dice.
- **AC-47.11** — SI un platillo queda con un alérgeno y una etiqueta que se contradicen (regla 9), ENTONCES EL sistema DEBERÁ pedirle al dueño que escoja antes de guardarlo, de continuar desde la revisión del PDF o de marcarlo desde la lista.
- **AC-47.20** — SI al tocar Guardar o Continuar aparece una marca que el dueño no había visto, ENTONCES EL sistema DEBERÁ enseñársela y no guardar ni avanzar con ese toque.
- **AC-47.21** — EL sistema NO DEBERÁ detener por nada de esto que un platillo se marque como agotado o disponible.

*(AC-47.20 y AC-47.21 nacieron en la revisión; por eso no van en orden.)*

### Reglas de la lista

Dicen cuándo un texto «nombra» un alérgeno. Las usan igual el panel y el teléfono. Las palabras y las excepciones están en el anexo.

| # | Regla | Ejemplo |
|---|---|---|
| 1 | Palabras completas, en singular o plural, sin distinguir acentos ni mayúsculas | «Queso» marca; «pancita» no es «pan» |
| 2 | Se mira todo el texto del platillo: nombre, descripción (con sus variantes) y «¿Qué lleva?». No sólo lo que cambió | La variante «Camarón» marca Mariscos |
| 3 | «Sin» y «libre de» quitan sólo el alimento que les sigue, y los que sigan con «ni». «Con o sin» no quita nada. Algo que dice «sin gluten» justo después no marca Gluten | «Sin queso ni crema» y «pan sin gluten» no marcan; «sin picante, con queso Oaxaca» y «con o sin huevo», sí |
| 4 | Las excepciones del anexo no marcan. Ante cualquier otra duda, se marca | «Crema de cacahuate» marca Cacahuate, no Lácteos |
| 5 | Una pregunta por alérgeno y platillo, aunque lo nombren varias palabras | «Queso panela, crema» pregunta una vez por Lácteos |
| 6 | Una marca del panel que aún no se guarda se va si su palabra desaparece. Una ya guardada la quita sólo el dueño | Borrar «queso» antes de guardar quita Lácteos |
| 7 | Quitar con la × un alérgeno que el texto nombra vale como «No lo lleva» | |
| 8 | «No lo lleva» vale para los trozos que lo nombran. Un trozo va entre comas, puntos, «·» o renglones, y sus cifras no cuentan. Si un trozo cambia o aparece otro, se pregunta de nuevo | Contestó por «Crema de elote»; si añade «con un toque de crema ácida», se le pregunta. Si sólo cambia un precio, no |
| 9 | Se contradicen: «Sin gluten» con Gluten; «Vegano» con Huevo, Lácteos, Pescado o Mariscos; «Vegetariano» con Pescado o Mariscos. Quedarse con la etiqueta vale como «No lo lleva» | Esquites «Vegano» con «mayonesa»: el dueño escoge «Lleva huevo» o «Es vegano» |

**Parte 2 · «¿Qué lleva?»**

- **AC-47.12** — DONDE el dueño haya escrito qué lleva un platillo, EL sistema DEBERÁ enseñarlo en su detalle con las palabras del dueño y separado de los alérgenos.
- **AC-47.13** — EL sistema DEBERÁ decir, al final de ese mismo texto, que no es todo lo que lleva.
- **AC-47.14** — SI el dueño no escribió qué lleva un platillo, ENTONCES EL sistema NO DEBERÁ enseñar en su lugar ningún título, hueco ni aviso.
- **AC-47.15** — EL sistema DEBERÁ dejar que el dueño escriba, cambie y borre qué lleva cada platillo, recomendárselo junto al renglón, y NO DEBERÁ pedirlo para guardar ni para publicar.
- **AC-47.16** — CUANDO se importe una carta, EL sistema DEBERÁ dejar vacío qué lleva cada platillo. *(Depende de `[ACLARAR-4]`.)*
- **AC-47.17** — MIENTRAS el teléfono no tenga red y conserve el menú, EL sistema DEBERÁ enseñar qué lleva un platillo igual que con red.
- **AC-47.18** — CUANDO el propietario descargue su carta, EL sistema DEBERÁ incluir qué lleva cada platillo. *(Amplía AC-44.23.)*

**Parte 3 · El mesero** *(sólo si contestas que sí a `[ACLARAR-3]`)*

- **AC-47.19** — CUANDO alguien del personal toque un platillo en su app, EL sistema DEBERÁ enseñarle los alérgenos marcados, o que el restaurante no dijo cuáles lleva, junto con qué lleva y que pregunte en la cocina antes de contestar por una alergia.

## Escenarios (uno por criterio)

- **AC-47.1** · Dado «Esquites con tuétano» con Huevo marcado · Cuando Ana lo ve en el menú y lo abre · Entonces la tarjeta dice «Contiene: Huevo. De los demás, pregunta.» y el detalle, «Contiene: Huevo. De los demás alérgenos el restaurante no dijo nada: pregunta.»
- **AC-47.2** · Dado el menú de La Ceiba · Cuando Beto pone filtros · Entonces lee:

  | Filtro | Texto |
  |---|---|
  | Lácteos | «18 platillos. Por Lácteos sólo quitamos los que el restaurante marcó. Si tienes una alergia, pregunta.» |
  | Lácteos y Huevo | «17 platillos. Por Lácteos o Huevo sólo quitamos los que el restaurante marcó. Si tienes una alergia, pregunta.» |
  | Lácteos y la etiqueta Vegetariano | «2 platillos. Por Lácteos sólo quitamos…» y lo mismo |
  | Lácteos, y busca «chile» | «4 platillos. Por Lácteos sólo quitamos…» y lo mismo |
  | Lácteos, y busca «queso» | «1 platillo. Por Lácteos sólo quitamos…» y lo mismo. El que queda es la sopa de tortilla |
  | No queda ninguno, o no hay filtro de alérgeno | Lo mismo que hoy |

- **AC-47.3** · Dada la «Sopa de tortilla» («queso panela, crema») sin lácteos marcados · Cuando Beto filtra Lácteos · Entonces la sopa sigue en la lista y su tarjeta dice «Dice "queso": pregunta».
- **AC-47.5** · Dado que Doña Lupe edita los esquites · Cuando escribe «mayonesa de chile pasilla» y sale del campo · Entonces aparece Huevo marcado y «Marcamos Huevo porque escribiste "mayonesa"», con «No lo lleva» al lado. Mientras escribe no aparece nada.
- **AC-47.6** · Dado que contestó «No lo lleva» por la mayonesa de los esquites (es vegana) · Cuando otro día les cambia el precio · Entonces nadie le pregunta; si cambia «mayonesa de chile pasilla» por «mayonesa de la casa», sí.
- **AC-47.7** · Dada esa misma respuesta · Cuando Ana abre los esquites · Entonces no lee «sin huevo» en ninguna parte.
- **AC-47.8** · Dado el PDF de prueba de La Ceiba, donde cinco platillos nombran un alérgeno que el lector no sugirió, y una torta añadida con la variante «Camarón» · Cuando el dueño llega a la revisión · Entonces los seis ya lo tienen marcado y arriba lee «Marcamos alérgenos en 6 platillos por lo que dice tu carta. Lo que tu carta no dice, no lo sabemos.»
- **AC-47.9** · Dada La Ceiba publicada como hoy · Cuando Doña Lupe abre Menú · Entonces ve los cinco platillos con sus palabras, y la sopa («queso», «panela», «crema») con una sola pregunta; la sopa sigue publicada sin lácteos marcados hasta que ella toca «Marcar».
- **AC-47.10** · Dado que contestó cuatro de los cinco · Cuando contesta el último · Entonces lee «Ya no quedan palabras por revisar. Tu carta no dice todo: pregunta en la cocina por los moles, las salsas y los empanizados.» Al volver a Menú ya no está. Quien nunca tuvo pendientes no lo ve.
- **AC-47.11** · Dados unos esquites con la etiqueta «Vegano» · Cuando el dueño escribe «mayonesa» y toca Guardar, toca Continuar en la revisión o toca «Marcar» en la lista · Entonces no se guarda y se le pide escoger «Lleva huevo» (se va la etiqueta) o «Es vegano» (se va la marca, como «No lo lleva»).
- **AC-47.20** · Dado que Doña Lupe escribe «mayonesa» y toca Guardar sin salir antes del campo · Cuando aparece Huevo con ese mismo toque · Entonces no se guarda; el segundo toque sí guarda, con Huevo. Un segundo toque pegado al primero no cuenta (600 ms, el mismo supuesto que al validar un pago, T-4.31).
- **AC-47.21** · Dados esos esquites con una contradicción sin resolver, un sábado a las 21:00 · Cuando Marisol o Doña Lupe los marcan como agotados · Entonces quedan agotados sin ninguna pregunta.
- **AC-47.12** · Dado el mole con «almendra, cacahuate, ajonjolí, chocolate» · Cuando Ana abre su detalle · Entonces lee esas cuatro cosas, en ese orden, arriba de «Contiene».
- **AC-47.13** · Dado el mismo mole · Cuando lee ese renglón completo · Entonces termina en «No es todo.»
- **AC-47.14** · Dada la «Limonada», sin ese dato · Cuando alguien la abre · Entonces su detalle no menciona el dato que falta.
- **AC-47.15** · Dado un platillo nuevo con nombre y precio · Cuando el dueño lee en el renglón «Opcional. Te lo recomendamos en moles, salsas y empanizados.» y guarda sin escribirlo · Entonces se guarda y se publica.
- **AC-47.16** · Dado el PDF de prueba de La Ceiba · Cuando termina la importación y el dueño confirma · Entonces los 20 platillos quedan sin ese dato. La descripción es la de su carta; Agua del día y Limonada llevan además sus tamaños, como hoy («Chico $45 · Grande $65» y «Chico $55 · Grande $75»).
- **AC-47.17** · Dado que Ana ya abrió el menú · Cuando se queda sin red y abre el mole · Entonces lee qué lleva.
- **AC-47.18** · Dado el mole con ese dato · Cuando Doña Lupe descarga su carta · Entonces el archivo lo trae en su propia columna.
- **AC-47.19** · Dado que Marisol, mesera, abre «Agotado» en su app y busca «mole» · Cuando toca el nombre del platillo (hoy la fila sólo tiene su interruptor, que sigue igual) · Entonces, ahí mismo, ve «Contiene», qué lleva y «Si es por una alergia, pregunta en la cocina antes de contestar.» Si nadie marcó alérgenos, en lugar de «Contiene» lee «El restaurante no dijo qué alérgenos lleva.»

---

## Cuando lo escrito y lo marcado no coinciden

| Qué pasó | Quién se da cuenta | Qué ve el comensal mientras tanto |
|---|---|---|
| Escribió «queso» y no marcó Lácteos | El dueño, en ese momento. Si no hace nada, queda marcado | «Contiene: Lácteos» |
| Ya estaba publicado así | El dueño, en su lista | Con el filtro puesto, la palabra en la tarjeta (si escoges (b) en la 2) |
| Ya estaba publicado «Vegano» y con Huevo | El dueño, en su lista | Las dos cosas, como hoy |
| Dijo «No lo lleva» y sí lo llevaba | Nadie en Carta | Con el filtro puesto, la palabra en la tarjeta (si escoges (b) en la 2) |
| Marcó Lácteos y no lo escribió | Nadie: no hace falta | «Contiene: Lácteos» |
| Lo lleva, y no está escrito ni marcado | **Nadie** | «De los demás alérgenos el restaurante no dijo nada: pregunta» |

La última fila es el riesgo que queda. La única defensa es que la pantalla no diga más de lo que sabe y que el comensal pregunte.

## Decisiones de diseño y por qué

1. **Marcar primero y preguntar después.** Si el panel sólo preguntara «¿lleva lácteos?», quien tiene prisa contestaría que no. Marcado de entrada, no hacer nada deja el lado seguro: a lo mucho, alguien deja de ver un platillo que sí podía comer.
2. **Una lista fija de palabras, no un modelo.** Tiene palabras que nombran el alimento (queso, robalo, harina), nunca nombres de platillos (mole, milanesa). De «milanesa» se deduce el pan; de «queso» no se deduce nada, lo dice. Está completa en el anexo.
3. **Una frase, no fichas.** Tres fichas sueltas parecen un resumen oficial del platillo. Una frase puede terminar en «No es todo».
4. **«¿Qué lleva?», no «Ingredientes».** La palabra «Ingredientes» le pide al dueño la receta completa y le promete al comensal una lista completa. La ayuda dice: «Opcional. Te lo recomendamos en moles, salsas y empanizados. Pon lo que siempre lleva y tu descripción no dice, como la almendra del mole. Si no estás seguro de algo, no lo pongas.» Así se cumple «opcionales y muy recomendados al restaurante»: se recomienda donde más falta hace y no se pide.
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
| No guardar con una contradicción (AC-47.11) o una marca sin ver (AC-47.20) | El dueño | Al dueño, un toque más. No detiene pedidos ni marcar agotado (AC-47.21) |
| La palabra en la tarjeta (AC-47.3) | El propio filtro del comensal | A nadie: se calcula en su teléfono y no viaja |

- **Un sábado a las 21:00, sin ataque.** Nadie edita la carta y nada nuevo suena. Lo que sí crece son las preguntas al mesero, porque la pantalla ahora invita a hacerlas; llamar sigue limitado a una vez cada 3 minutos por mesa (T-4.33). Por eso importa `[ACLARAR-3]`.
- **El mismo sábado, con ataque.** Un comensal no puede escribir nada de esto. Quien tenga la cuenta del dueño ya puede hoy desmarcar un alérgeno; esta spec no lo empeora ni lo arregla.
- **Un PDF preparado con mala intención** no puede llenar «¿Qué lleva?» (AC-47.16, si escoges (a) en la 4). Su descripción pasa por la revisión del dueño, como hoy.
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
- **(c) Sólo la parte 1.** Lo mismo que (b), y E1 se cierra sin ingredientes. Se aparta de tu respuesta del 12 de noviembre, anotada como «opcionales y muy recomendados al restaurante» (04 §11).

*Recomiendo (a).* La parte 1 corrige algo que hoy puede enfermar a alguien. La 2 es chica una vez hecha la 1, y ya la habías aceptado. En contra: el dueño simulado dijo que llenaría de 6 a 10 platillos de 50 y que a él le sirve poco.

**[ACLARAR-2] ¿Qué ve quien filtra un alérgeno, cuando el platillo lo nombra y no está marcado?**
*Escenario.* Sábado, 21:00. Doña Lupe no ha abierto su lista de pendientes. Beto, que no puede tomar leche, filtra Lácteos. La sopa de tortilla dice «queso panela, crema» y nadie la marcó.
- **(a) Como hoy.** La sopa sale igual que las demás. Si Beto escoge por la foto, no se entera.
- **(b) Sale, con la palabra a la vista:** «Dice "queso": pregunta». También sale si Doña Lupe ya contestó que no lo lleva: con mayonesa vegana, quien filtra huevo lee «Dice "mayonesa": pregunta».
- **(c) No sale,** como si estuviera marcada. Beto cree que el filtro lo revisó todo.

*Recomiendo (b).* Le enseña justo lo que sabemos. Con (c), la lista se ve más segura de lo que es: un platillo que lleva crema, y cuyo texto no la nombra, seguiría ahí.

**[ACLARAR-3] ¿Lo ve también el mesero en su app?**
*Escenario.* Ana llama a Marisol y le pregunta si el mole lleva nueces. La app de Marisol sólo tiene los nombres: va a la cocina o contesta de memoria. Si Ana le enseña su teléfono, Marisol sabe menos que ella.
- **(a) No.** Es una tarea menos.
- **(b) Sí.** Marisol busca «mole» donde hoy marca «Agotado», lo toca y ve lo mismo que Ana, con «Si es por una alergia, pregunta en la cocina antes de contestar».

*Recomiendo (b).* Todas las frases nuevas mandan a preguntarle al mesero. La guía del Reino Unido recomienda que el personal consulte información escrita ([FSA, párrafo 75](https://www.gov.uk/government/publications/allergen-information-for-non-prepacked-foods-best-practice/allergen-information-for-non-prepacked-foods-best-practice), publicada el 24 de febrero de 2025, leída el 25 de diciembre de 2026). En contra: Marisol puede leer esa lista corta y contestar «pues eso es lo que lleva». Por eso la frase manda a la cocina.

**[ACLARAR-4] ¿Que el PDF llene el renglón «¿Qué lleva?»?**
Es el renglón opcional nuevo de cada platillo. Lo pregunto porque tu respuesta del 12 de noviembre se anotó así: «opcionales y muy recomendados al restaurante; cambia el contrato, el editor, la importación y el detalle» (04 §11).
*Escenario.* Doña Lupe sube su carta. En ella el guacamole dice «Aguacate, chile serrano, totopos de maíz azul», y el mole, «Pierna de pato confitada, arroz blanco, plátano macho».
- **(a) No lo llena.** El guacamole ya dice qué lleva en su descripción, que la importación copia tal cual. El renglón del mole queda vacío hasta que ella lo escriba.
- **(b) Copia lo que la carta diga.** El guacamole diría lo mismo dos veces. El mole diría «pato, arroz, plátano», que no es lo que hace falta saber.
- **(c) Lo propone el modelo.** Pondría cacahuate y almendra en el mole porque los moles suelen llevarlos, no porque éste los lleve.

*Recomiendo (a).* (b) repite y (c) inventa. Con (a), de esa lista sólo la importación no cambia.

## Datos por conseguir

| Dato | Cómo se consigue |
|---|---|
| Si «No es todo.» y «De los demás alérgenos el restaurante no dijo nada» se leen y se entienden | Enseñarle el detalle del mole a cinco personas, una de ellas con alergia, y preguntar «¿lleva trigo?». Si contestan «no», la frase no sirve |
| Cuántos platillos nombran un alérgeno sin marcarlo en cartas reales | Pasar la lista sobre las cartas del piloto. Lo de hoy sale de cartas que escribimos nosotros |
| Cuántas palabras faltan o sobran en la lista | Que alguien de cocina lea el anexo; después, contar los «No lo lleva» del primer restaurante |
| Cuánto tarda un dueño en contestar la lista y en escribir qué lleva un platillo | Cronometrarlo en el alta del primer restaurante, junto con S4 |
| Si la ley mexicana pide algo a un restaurante sobre alérgenos en su menú | Preguntar al abogado junto con T8 (`docs/legal/terminos.md`). No lo encontré confirmado |

## Qué se comprobó, y cómo

Todo el 25 de diciembre de 2026, sobre `2b23e37`, en la máquina de la sesión. Los guiones no se guardaron en el repositorio.

- **Escrito y sin marcar:** las reglas y el anexo (81 palabras y 26 excepciones), ejecutados sobre el nombre, la descripción y las variantes. En la semilla, 5 de 22 platillos: esquites (mayonesa), sopa de tortilla (queso, panela, crema), pescado zarandeado (robalo), pastel de elote (helado) y churros (cajeta). En los dos PDF de prueba, 9 de 37. Ninguna carta trae contradicciones de etiqueta, y ninguna es de un restaurante real. También se ejecutaron los ejemplos de las reglas 1 a 5; las reglas 6 a 9 son de pantalla y no hay nada que ejecutar todavía.
- **Sin ningún alérgeno marcado:** 15 de los 22 platillos de la semilla.
- **Descripciones que ya enumeran algo:** 14 de 22 (traen al menos una coma).
- **Conteos del filtro (AC-47.2):** el buscador y los filtros de hoy, ejecutados sobre los 22 platillos de la semilla: 18, 17, 2, 4 y 1.
- **Tamaño del menú,** con gzip: La Ceiba, 3,140 bytes. Con 50 platillos, 5,047 bytes sin el dato y 5,399 con él en todos (81 letras de promedio, inventadas). Sin comprimir crece 5 KB. Los 50 repiten los 22 de la semilla: una carta real comprime algo menos.
- **Trabajo del dueño con 50 platillos:** obligatorio, ninguno. A la tasa de La Ceiba serían unos 11 por contestar (50 × 5 ÷ 22), un minuto o dos en total [supuesto del dueño simulado]. Escribir qué lleva, de uno a dos minutos cada uno [supuesto suyo]: los 6 a 10 que dijo que llenaría son de 6 a 20 minutos.

**Dos fallos de hoy, encontrados al comprobar,** los corrige T-4.76, aparte y antes de v0.3.0: el filtro de nueces no quitaba lo marcado como «nueces», y un alérgeno escrito sin tocar «Agregar» se perdía.

---

## Impacto en el plan (propuesta, no decisión)

- **¿ADR?** No. No cambia ninguna decisión tomada.
- **02 (arquitectura):** sin cambios de fondo. El menú conserva su caché de 30 s y su ETag; un cambio del dueño llega como hoy, en ≤ 60 s (AC-04.4).
- **03 (datos):** dos columnas en `platillo`: el texto de qué lleva, opcional, hasta 300 letras, y las respuestas «No lo lleva» con su trozo de texto, una lista vacía por defecto. Sin índice: nadie busca por ellas. Cada tarea trae su columna en su propia migración, sólo de expansión. Ocupan unos 5 KB por restaurante de 50 platillos (cálculo: 50 × 100 bytes); un platillo ya ocupa de 1.4 a 1.9 KB ([disco e historial](../../research/2026-11-14-disco-e-historial.md)).
- **Contrato:** qué lleva, opcional en el menú público, el detalle y el platillo del panel. Las respuestas, sólo en el panel y al confirmar una importación. En la app del personal, si contestas que sí a 3, los alérgenos y qué lleva en la búsqueda de platillos.
- **Pestañas abiertas:** un teléfono con la versión anterior ignora el dato. Un panel anterior no lo borra, porque sólo manda lo que cambió. Tras una marcha atrás, un panel nuevo que siga abierto no podría confirmar una importación con respuestas hasta recargar: la lista sólo se manda si trae alguna.
- **Marcha atrás:** la versión anterior ignora las dos columnas y las filas siguen valiendo. **Trampa:** el borrador guardado de una importación (`importacion_menu.resultado`) rechaza claves que no conoce; si las respuestas entraran ahí, volver a la versión anterior daría un error al abrirla. Viajan al confirmar en una lista aparte, que va a la columna del platillo y no se guarda en el borrador ni entra en lo que se le pide al lector del PDF.
- **Importación:** si escoges (a) en la 4, no cambian ni las instrucciones del lector ni su costo.
- **Copia sin conexión:** el teléfono ya guarda el menú completo, así que el dato va incluido.
- **Peso de la página:** son 107 textos cortos; `presupuesto.mjs` lo vigila.
- **Textos legales:** `docs/legal/terminos.md` (líneas 40, 41, 72 y 114) y `docs/piloto/acuerdo.md` (43, 88 y 105) hablan de alérgenos. Habría que sumar qué lleva el platillo, con el abogado. La que más importa es la 105: el restaurante responde de los alérgenos que confirmó, y ahora algunos los marcará el panel. Hay que preguntar quién responde de uno que el panel marcó de más o dejó sin marcar.
- **Criterios que se tocan:** AC-44.23 se amplía con una columna. AC-05.2 y AC-05.3 no cambian: siguen el conteo y el aviso permanente. Las reglas las aplican el panel y el teléfono, no el servidor.

### Tareas propuestas (sin número)

T-4.76 (un alérgeno, un nombre, y nada se pierde al guardar) ya está en el plan y va antes que éstas.

**B · Lo escrito y lo marcado coinciden.**
**Depende de:** T-4.76 · **Carril:** los dos (una columna, el contrato del panel, el editor, la revisión, el Menú del panel y el menú del comensal) · **Modelo:** Opus `xhigh`: es donde un error enferma a alguien · **Criterios:** AC-47.1 a AC-47.11 (sin el 4), AC-47.20 y AC-47.21
**Verificar:** sobre la semilla, la lista del dueño trae exactamente los cinco platillos medidos; cada ejemplo de la tabla de reglas es una prueba, y otra ata el anexo a la única lista del código; un «No lo lleva» dado en la revisión del PDF sigue contestado tras confirmar; el aviso que aparece al salir de un campo no mueve el botón Guardar bajo el dedo; recorrido en Chromium y WebKit.
**Marcha atrás:** volver a la versión anterior; la columna se queda sin uso.

**C · «¿Qué lleva?».**
**Depende de:** B, siempre · **Carril:** los dos (una columna, el menú público, el editor, el detalle, el archivo de la carta y la semilla) · **Modelo:** Opus `high` · **Criterios:** AC-47.12 a AC-47.18
**Verificar:** el detalle del mole en Chromium con y sin red; escribir «almendra» en «¿Qué lleva?» marca «Nueces y frutos secos»; un panel de la versión anterior guarda otro cambio y el dato sigue; el campo nuevo entra en `CAMPOS` de `verificar-textos.mjs`; `presupuesto.mjs` en verde.
**Marcha atrás:** como B.

**D · El mesero lo ve.** *Sólo si contestas que sí a 3.*
**Depende de:** B, y C si entra · **Carril:** los dos (la búsqueda de platillos de `/op`) · **Modelo:** Opus `high` · **Criterios:** AC-47.19
**Verificar:** Marisol busca «mole», lo toca y ve lo mismo que el comensal; marcar «Agotado» sigue a un toque.
**Marcha atrás:** volver a la versión anterior; no toca la base.

**Al aprobarse,** los AC-47.y entran a `docs/plan/01_Alcance_v1.md` §6; sin eso, `verificar_trazabilidad.py` no los conoce. La línea que ya promete ingredientes en el detalle (01 §3.2) se ajusta a «qué lleva, si el restaurante lo escribió».

---

## Lecturas que Calvin aprueba al fusionar

1. La parte 2 nunca entra sin la parte 1.
2. El panel marca el alérgeno solo y el dueño lo quita, no al revés. En lo ya publicado no cambia nada hasta que el dueño lo toca.
3. La lista tiene palabras de alimentos, no nombres de platillos. «Milanesa» y «mole» no avisan.
4. Se llama «¿Qué lleva?» en el panel y «Algo de lo que lleva» en el teléfono, no «Ingredientes». Es texto libre de hasta 300 letras [supuesto: en 81 cupieron unas seis cosas] y va sin emoji.
5. Sale en el detalle, no en la tarjeta del menú.
6. Un platillo sin ese dato se ve como hoy: no dice que le falta.
7. «No lo lleva» queda guardado para el dueño y nunca se le enseña al comensal.
8. No se puede guardar un platillo que se contradice: «Sin gluten» con Gluten, «Vegano» con huevo, lácteos, pescado o mariscos, «Vegetariano» con pescado o mariscos.
9. Si al guardar aparece una marca nueva, el primer toque la enseña y el segundo guarda.
10. Ante la duda, se marca de más: «pan de elote» sale con Gluten hasta que el dueño diga que no.
11. Los filtros siguen usando sólo lo marcado como alérgeno, y siguen sin salir del teléfono.
12. «Muy recomendados al restaurante» (tu respuesta del 12 de noviembre) se cumple con la ayuda del renglón. No se pide para guardar ni publicar, y nadie se lo recuerda después.

---

## Anexo — Palabras que nombran un alérgeno

Se leen con las «Reglas de la lista». Hay que revisarlo con alguien de cocina antes de construirlo.

| Alérgeno | Palabras |
|---|---|
| Lácteos | lácteo, leche, queso, quesillo, panela, requesón, parmesano, mozzarella, manchego, cotija, ricotta, mascarpone, crema, mantequilla, nata, yogur, yogurt, cajeta, helado |
| Huevo | huevo, yema, mayonesa, alioli, merengue |
| Gluten | gluten, trigo, harina, sémola, cebada, centeno, pan, panko, empanizado, empanizada, pasta, fideo, galleta, cerveza |
| Cacahuate | cacahuate, cacahuete, maní |
| Nueces y frutos secos | frutos secos, nuez, nueces, almendra, avellana, pistache, pistacho, piñón |
| Soya | soya, soja, tofu, edamame, miso |
| Ajonjolí | ajonjolí, sésamo, tahini |
| Pescado | pescado, atún, robalo, salmón, huachinango, mojarra, tilapia, trucha, bacalao, sardina, anchoa, cazón |
| Mariscos | marisco, camarón, langostino, langosta, jaiba, cangrejo, pulpo, calamar, almeja, ostión, mejillón, callo de hacha |

| No marca | Cuando dice |
|---|---|
| Lácteos | leche de coco, leche de almendra, leche de soya, leche de avena, leche de arroz, leche de tigre, crema de cacahuate, crema de coco, crema de almendra, mantequilla de cacahuate, mantequilla de almendra, queso de puerco, té helado, café helado |
| Gluten | harina de arroz, harina de maíz, harina de almendra, harina de coco, harina de garbanzo, pasta de chile, pasta de achiote, pasta de tamarindo, pasta de jitomate, pasta de ajonjolí, pasta de almendra |
| Nueces y frutos secos | nuez moscada |
