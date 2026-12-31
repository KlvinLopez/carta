# Spec 009 — Los ingredientes del platillo

**Fecha:** 2026-12-25 · **Estado:** aprobada (Calvin, 25 de diciembre de 2026: tarjeta E1, con B33, B34, B35 y B36; enmendada ese día con B37 a B40, y el 26 con B43) · **Pedida por:** Calvin (tarjeta E1, aceptada el 12 de noviembre de 2026 «como alcance por especificar») · **Historia:** US-47 (nueva) · **ADR:** no pide ninguno

---

## 0. En una página

Pediste que el detalle del platillo enseñe sus ingredientes. Se puede, y es barato. Lo delicado es otra cosa: **una lista corta se lee como si fuera completa.** Quien tiene alergia al trigo lee «almendra, cacahuate, ajonjolí, chocolate», no ve trigo y pide el mole.

Al revisarlo salió algo que ya pasa hoy. En la carta de prueba de La Ceiba, **5 de 22 platillos nombran algo que puede dar alergia y no lo tienen marcado** (medido el 25 de diciembre, ver «Qué se comprobó»). La sopa de tortilla dice «queso panela, crema» y no tiene marcados lácteos: quien filtra lácteos la sigue viendo. Por eso la spec empieza por ahí.

| Parte | Qué cambia para el comensal | Qué cambia para el dueño |
|---|---|---|
| **1. Lo escrito y lo marcado coinciden** | «Contiene: Huevo» deja de parecer la lista completa, y el filtro dice que sólo quitó los que el restaurante marcó | Si escribe «queso», el panel marca Lácteos solo y se lo dice. También le enseña los platillos que ya publicó así |
| **2. «¿Qué lleva?»** | En el detalle: «Algo de lo que lleva: almendra, cacahuate, ajonjolí, chocolate. No es todo.» | Un renglón opcional en cada platillo. Al subir el PDF, Carta le pregunta «¿Lleva algo de esto?» y entra sólo lo que él toque |
| **3. El mesero** | Le contesta alguien que ve los alérgenos marcados y qué lleva | Nada |

**Así se vería el mole:**

> **Mole negro de Oaxaca** · $385.00
> Pierna de pato confitada, arroz blanco, plátano macho
> **Algo de lo que lleva:** almendra, cacahuate, ajonjolí, chocolate. No es todo.
> **Contiene:** Cacahuate, Nueces y frutos secos, Ajonjolí. De los demás alérgenos el restaurante no dijo nada: pregunta.

**Lo que contestaste** (tarjeta E1, 25 de diciembre): las dos partes antes del piloto, primero la 1; quien filtra ve la palabra, «Dice "queso": pregunta»; el mesero lo ve donde hoy marca «Agotado»; y al subir el PDF «lo propone el modelo y el dueño lo revisa».

**Lo que no cambia:** los filtros siguen usando sólo lo marcado y no salen del teléfono. Un platillo sin «¿Qué lleva?» se ve como hoy.

**Lo que esto no arregla.** Si la carta no dice que el mole lleva cacahuate y el dueño no lo escribe, nadie se entera. Carta sólo ve lo que está escrito. Tampoco sabe si comparten freidora ni si ayer cambió la receta.

**Tamaño:** cinco tareas y ninguna pantalla nueva. Las propuestas cuestan cerca de un peso por carta de 50 platillos [supuesto; cálculo en «Impacto»].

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
- **AC-47.3** — MIENTRAS haya un filtro de alérgeno puesto, SI un platillo no tiene marcado ese alérgeno y su texto lo nombra (reglas 1 a 4), dice que no lo lleva, o habla de una leche o una harina de otra cosa (regla 10), ENTONCES EL sistema DEBERÁ enseñar, en su tarjeta y al abrirlo, la palabra o la frase que lo dice, como la escribió el restaurante, y pedir que se pregunte. *Enmendado con T-4.149 (Spec 012, AC-50.2):* ese platillo tampoco se agrega con un toque desde el menú: en lugar del «+» dice «Ver» y lo abre, donde el aviso está junto al botón de agregar.
- **AC-47.4** — Retirado antes de aprobarse: lo cubre T-4.76. El número no se reutiliza.
- **AC-47.5** — CUANDO el dueño salga de un campo o toque Guardar y el texto del platillo nombre un alérgeno sin marcar ni contestar, EL sistema DEBERÁ marcarlo a la vista, decir por qué palabra y ofrecer «No lo lleva».
- **AC-47.6** — CUANDO el dueño conteste «No lo lleva», EL sistema NO DEBERÁ volver a marcar ni a preguntar por ese alérgeno en ese platillo mientras no cambie el trozo de texto que lo nombra (regla 8), y DEBERÁ quitar de «¿Qué lleva?» sólo lo que sea exactamente la palabra: lo demás se queda como se escribió (regla 7; Calvin, 26 de diciembre de 2026, B43).
- **AC-47.7** — EL sistema NO DEBERÁ enseñarle al comensal la respuesta «No lo lleva», ni como «sin lácteos» ni de otra forma. La frase «sin queso» que enseña AC-47.3 es de la carta, sale haya o no respuesta, y siempre con «pregunta».
- **AC-47.8** — CUANDO el dueño revise el borrador de su PDF, EL sistema DEBERÁ traer ya marcados los alérgenos que la carta nombra, también en las variantes, y decir arriba, una sola vez, en cuántos platillos lo hizo.
- **AC-47.9** — MIENTRAS haya platillos publicados que nombran un alérgeno sin marcar ni contestar, o con una contradicción (regla 9), EL sistema DEBERÁ enseñarle al dueño cuáles son y por qué, con una sola pregunta por alérgeno y platillo, sin cambiar nada publicado hasta que el dueño lo toque.
- **AC-47.10** — CUANDO el dueño conteste el último de esos platillos, EL sistema DEBERÁ decir en su lugar, hasta que salga de esa pantalla, que sólo revisó lo que está escrito y que falta preguntar en la cocina por lo que la carta no dice.
- **AC-47.11** — SI un platillo queda con un alérgeno y una etiqueta que se contradicen (regla 9), ENTONCES EL sistema DEBERÁ pedirle al dueño que escoja antes de guardarlo, de continuar desde la revisión del PDF o de marcarlo desde la lista.
- **AC-47.20** — SI al tocar Guardar o Continuar aparece una marca que el dueño no había visto, ENTONCES EL sistema DEBERÁ enseñársela y no guardar ni avanzar con ese toque.
- **AC-47.21** — EL sistema NO DEBERÁ detener por nada de esto que un platillo se marque como agotado o disponible.

- **AC-47.27** — EL sistema NO DEBERÁ decir, en el nombre del filtro de alérgenos ni en lo que lo acompaña, que los platillos que quedan no los llevan.

*(Los números no van en orden: AC-47.20 en adelante se añadieron después.)*

### Reglas de la lista

Dicen cuándo un texto «nombra» un alérgeno. Las usan igual el panel y el teléfono, salvo la 10, que es sólo del teléfono. Las palabras y las excepciones están en el anexo.

| # | Regla | Ejemplo |
|---|---|---|
| 1 | Palabras completas, en singular o plural, sin distinguir acentos ni mayúsculas | «Queso» marca; «pancita» no es «pan» |
| 2 | Se mira todo el texto del platillo: nombre, descripción (con sus variantes) y «¿Qué lleva?». No sólo lo que cambió | La variante «Camarón» marca Mariscos |
| 3 | «Sin» y «libre de» quitan sólo el alimento que les sigue, y los que sigan con «ni». «Con o sin» no quita nada. Algo que dice «sin gluten» justo después no marca Gluten | «Sin queso ni crema» y «pan sin gluten» no marcan; «sin picante, con queso Oaxaca» y «con o sin huevo», sí |
| 4 | Las excepciones del anexo no marcan. Ante cualquier otra duda, se marca | «Crema de cacahuate» marca Cacahuate, no Lácteos |
| 5 | Una pregunta por alérgeno y platillo, aunque lo nombren varias palabras. Está marcado si alguno de sus alérgenos cae en esa opción del filtro (T-4.76) | «Queso panela, crema» pregunta una vez por Lácteos; con «queso fresco» marcado, ninguna |
| 6 | Una marca del panel que aún no se guarda se va cuando ya ninguna palabra del platillo la nombra. Una ya guardada la quita sólo el dueño | Borrar «queso» antes de guardar quita Lácteos, si no queda «crema» |
| 7 | Quitar con la × un alérgeno que el texto nombra vale como «No lo lleva». Igual con el botón y con «Es vegano». De «¿Qué lleva?» sale **sólo lo que es exactamente la palabra**, también en mayúsculas, sin acento, en plural o en diminutivo, salvo que nombre otro alérgeno que sí lleva. Lo demás se queda como se escribió, con su respuesta guardada (regla 8): decidido por Calvin el 26 de diciembre de 2026 (B43). Lo que trae algo entre paréntesis o corchetes no es sólo la palabra: se mira lo de dentro y, si se va entero, se va también | Sin lácteos, «crema, almendra» queda en «almendra» y «crema de kiwi, almendra» se queda igual: quien es alérgico al kiwi lo lee, y quien evita Lácteos lee «Dice "crema": pregunta». «Mazapán» sin cacahuate se queda, con Nueces marcado. Sin gluten, «pan (trigo y huevo), sal» queda en «pan (huevo), sal», y «pan (trigo), sal», en «sal» |
| 8 | «No lo lleva» vale para los trozos que lo nombran. Un trozo va entre comas, puntos, «·», «•» o renglones, y sus cifras y el «$» no cuentan. Si un trozo cambia o aparece otro, se pregunta de nuevo. Si desaparece, su respuesta se olvida: al volver, se pregunta | Contestó por «Crema de elote»; si añade «con un toque de crema ácida», se le pregunta. Si sólo cambia un precio, no |
| 9 | Se contradicen: «Sin gluten» con Gluten; «Vegano» con Huevo, Lácteos, Pescado o Mariscos; «Vegetariano» con Pescado o Mariscos. Quedarse con la etiqueta vale como «No lo lleva». Si la marca es del dueño y el texto la nombra, el aviso dice con qué palabra: por ella contesta | Esquites «Vegano» con «mayonesa»: el dueño escoge «Lleva huevo» o «Es vegano». Si Huevo ya lo había marcado él: «Está marcado Huevo y dice "mayonesa", pero tiene la etiqueta «Vegano».» |
| 10 | Lo que no marca por la regla 3, o por ser otra leche u otra harina, se le enseña a quien filtra ese alérgeno. Sale la frase desde «sin» o «libre de» hasta la palabra que lo nombra, o la frase del anexo. Son las excepciones que empiezan con «leche» (coco, almendra, soya, avena, arroz y tigre) y con «harina» (arroz, maíz, almendra, coco y garbanzo); las demás, no. Si en el platillo lo nombra otra palabra que no empieza una de esas frases, sale sólo esa palabra. Una de esas frases sale entera aunque marque, como «Leche de almendra +$10». Si en esa misma frase la carta ofrece además otra leche u otra harina que sí puede llevarlo (como «leche de coco o entera» o «harina de arroz o la tradicional»), sale sólo la palabra que avisa: «leche» o «harina», como la escribió el restaurante. Ante la duda de si la ofrece, también. En el panel no cambia nada: no marca ni pregunta | Con Lácteos: «Dice "sin queso": pregunta», «Dice "leche de coco": pregunta». Con Gluten, el pan sin gluten: «Dice "sin gluten": pregunta». Con Huevo, «cerveza clara», nada |

**Parte 2 · «¿Qué lleva?»**

- **AC-47.12** — DONDE el dueño haya escrito qué lleva un platillo, EL sistema DEBERÁ enseñarlo en su detalle con las palabras del dueño y separado de los alérgenos.
- **AC-47.13** — EL sistema DEBERÁ decir, al final de ese mismo texto, que no es todo lo que lleva.
- **AC-47.14** — SI el dueño no escribió qué lleva un platillo, ENTONCES EL sistema NO DEBERÁ enseñar en su lugar ningún título, hueco ni aviso.
- **AC-47.15** — EL sistema DEBERÁ dejar que el dueño escriba, cambie y borre qué lleva cada platillo, recomendárselo junto al renglón, y NO DEBERÁ pedirlo para guardar ni para publicar.
- **AC-47.16** — CUANDO el dueño revise la carta que subió, EL sistema DEBERÁ preguntarle, en los platillos donde tenga una propuesta, si llevan cada una de esas cosas, y decirle que las supone y que no salieron de su carta.
- **AC-47.17** — MIENTRAS el teléfono no tenga red y conserve el menú, EL sistema DEBERÁ enseñar qué lleva un platillo igual que con red.
- **AC-47.18** — CUANDO el propietario descargue su carta, EL sistema DEBERÁ incluir qué lleva cada platillo. *(Amplía AC-44.23.)*
- **AC-47.22** — EL sistema DEBERÁ pasar a «¿Qué lleva?» sólo las cosas propuestas que el dueño toque, una por una y en ese platillo, quitarlas si las toca otra vez, y mientras estén ahí tratarlas como texto suyo (reglas 1 a 9).
- **AC-47.23** — EL sistema NO DEBERÁ usar para nada una propuesta que nadie tocó: ni publicarla, ni marcar un alérgeno por ella, ni volver a enseñarla después de confirmar.
- **AC-47.24** — EL sistema NO DEBERÁ preguntar por nada que no esté en la lista del anexo, ni de un alérgeno que la carta ya nombra, niega o trae marcado en ese platillo, ni que contradiga una de sus etiquetas (regla 9). Se decide al abrir la revisión: lo que el dueño ponga en el renglón no quita fichas.
- **AC-47.25** — SI las propuestas fallan, tardan o llegan cortadas, ENTONCES EL sistema DEBERÁ entregar el borrador de la carta igual que sin ellas.
- **AC-47.26** — CUANDO el dueño abra un borrador leído antes de que hubiera propuestas, EL sistema DEBERÁ enseñarlo completo y sin ninguna.

**Parte 3 · El mesero**

- **AC-47.19** — CUANDO alguien del personal toque un platillo en su app, EL sistema DEBERÁ enseñarle los alérgenos marcados, o que el restaurante no dijo cuáles lleva, junto con qué lleva y que pregunte en la cocina antes de contestar por una alergia. *Enmienda del 29 de diciembre de 2026 (decisión B63 de Calvin):* con alguno marcado, DEBERÁ decirle también, en el mismo renglón, que de los demás el restaurante no dijo nada.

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

- **AC-47.3** · Dada la «Sopa de tortilla» («queso panela, crema») sin lácteos marcados · Cuando Beto filtra Lácteos · Entonces la sopa sigue en la lista y su tarjeta dice «Dice "queso": pregunta». De las tres palabras sale la primera; con dos filtros puestos, una por cada uno. Al abrir la sopa lee lo mismo, a la vista junto con el botón de agregar y sin bajar la pantalla. Sin filtro puesto no lo lee en ningún lado. Y con la regla 10:

  | El platillo dice | Filtro | Se lee |
  |---|---|---|
  | «Risotto de hongos, sin mantequilla» | Lácteos | «Dice "sin mantequilla": pregunta» |
  | «Latte. Leche de almendra +$10» | Lácteos | «Dice "Leche de almendra": pregunta» |
  | «Flan. Leche de coco, leche condensada» | Lácteos | «Dice "leche": pregunta» |
  | «Pastel sin huevo ni queso» | Lácteos | «Dice "sin huevo ni queso": pregunta» |
  | «Pan sin gluten» | Gluten | «Dice "sin gluten": pregunta» |
  | «Sin queso, con crema» | Lácteos | «Dice "crema": pregunta», y nada de «sin queso» |
  | «Cerveza clara» | Huevo | Nada |
  | «Leche de coco», con Lácteos ya marcado | Lácteos | No sale en la lista: el filtro lo quita |

- **AC-47.5** · Dado que Doña Lupe edita los esquites · Cuando escribe «mayonesa de chile pasilla» y sale del campo · Entonces aparece Huevo marcado y «Marcamos Huevo porque escribiste "mayonesa"», con «No lo lleva» al lado. Mientras escribe no aparece nada.
- **AC-47.6** · Dado que contestó «No lo lleva» por la mayonesa de los esquites (es vegana) · Cuando otro día les cambia el precio · Entonces nadie le pregunta; si cambia «mayonesa de chile pasilla» por «mayonesa de la casa», sí. Y dado «crema de kiwi, almendra» en «¿Qué lleva?» · Cuando contesta que no lleva lácteos · Entonces el renglón se queda igual y no se le vuelve a preguntar; si lo cambia a «crema de mamey», sí. Con «crema, almendra» queda «almendra».
- **AC-47.7** · Dada esa misma respuesta · Cuando Ana abre los esquites · Entonces no lee «sin huevo» en ninguna parte.
- **AC-47.8** · Dado el PDF de prueba de La Ceiba, donde cinco platillos nombran un alérgeno que el lector no sugirió, y una torta añadida con la variante «Camarón» · Cuando el dueño llega a la revisión · Entonces los seis ya lo tienen marcado y arriba lee «Marcamos alérgenos en 6 platillos por lo que dice tu carta. Lo que tu carta no dice, no lo sabemos.»
- **AC-47.9** · Dada La Ceiba publicada como hoy · Cuando Doña Lupe abre Menú · Entonces ve los cinco platillos con sus palabras, y la sopa («queso», «panela», «crema») con una sola pregunta; la sopa sigue publicada sin lácteos marcados hasta que ella toca «Marcar».
- **AC-47.10** · Dado que contestó cuatro de los cinco · Cuando contesta el último · Entonces lee «Ya no quedan palabras por revisar. Tu carta no dice todo: pregunta en la cocina por los moles, las salsas y los empanizados.» Al volver a Menú ya no está. Quien nunca tuvo pendientes no lo ve.
- **AC-47.11** · Dados unos esquites con la etiqueta «Vegano» · Cuando el dueño escribe «mayonesa» y toca Guardar, toca Continuar en la revisión o toca «Marcar» en la lista · Entonces no se guarda y se le pide escoger «Lleva huevo» (se va la etiqueta) o «Es vegano» (se va la marca, como «No lo lleva»).
- **AC-47.20** · Dado que Doña Lupe escribe «mayonesa» y toca Guardar sin salir antes del campo · Cuando aparece Huevo con ese mismo toque · Entonces no se guarda; el segundo toque sí guarda, con Huevo. Un segundo toque pegado al primero no cuenta (600 ms, el mismo supuesto que al validar un pago, T-4.31).
- **AC-47.27** · Dado el menú de La Ceiba · Cuando Ana abre los filtros · Entonces los alérgenos están bajo «Alérgenos que evitas», y en ningún lado lee «Sin estos alérgenos» ni «sin lácteos».
- **AC-47.21** · Dados esos esquites con una contradicción sin resolver, un sábado a las 21:00 · Cuando Marisol o Doña Lupe los marcan como agotados · Entonces quedan agotados sin ninguna pregunta.
- **AC-47.12** · Dado el mole con «almendra, cacahuate, ajonjolí, chocolate» · Cuando Ana abre su detalle · Entonces lee esas cuatro cosas, en ese orden, arriba de «Contiene».
- **AC-47.13** · Dado el mismo mole · Cuando lee ese renglón completo · Entonces termina en «No es todo.»
- **AC-47.14** · Dada la «Limonada», sin ese dato · Cuando alguien la abre · Entonces su detalle no menciona el dato que falta.
- **AC-47.15** · Dado un platillo nuevo con nombre y precio · Cuando el dueño lee en el renglón «Opcional. Te lo recomendamos en moles, salsas y empanizados.» y guarda sin escribirlo · Entonces se guarda y se publica.
- **AC-47.16** · Dado el PDF de prueba de La Ceiba, donde el mole dice «Pierna de pato confitada, arroz blanco, plátano macho», y que el modelo propuso almendra, cacahuate, ajonjolí, chocolate y pan · Cuando Doña Lupe llega a él en la revisión · Entonces «¿Qué lleva?» está vacío y debajo lee «¿Lleva algo de esto? Lo suponemos nosotros, no salió de tu carta. Toca sólo lo que sí lleva.», con «almendra», «cacahuate», «ajonjolí» y «pan» en fichas apagadas. El chocolate no está en la lista y no sale.
- **AC-47.17** · Dado que Ana ya abrió el menú · Cuando se queda sin red y abre el mole · Entonces lee qué lleva.
- **AC-47.18** · Dado el mole con ese dato · Cuando Doña Lupe descarga su carta · Entonces el archivo lo trae en su propia columna.
- **AC-47.22** · Dadas esas cuatro fichas · Cuando toca «almendra» y «cacahuate», y añade a mano «chocolate» · Entonces el renglón dice «almendra, cacahuate, chocolate» y quedan marcados Nueces y frutos secos y Cacahuate, cada uno con su «No lo lleva». Ningún botón las toca todas. Si toca «almendra» otra vez, sale del renglón y se va Nueces y frutos secos; si la toca de nuevo, vuelve a marcarse, aunque antes hubiera contestado «No lo lleva».
- **AC-47.23** · Dada la milanesa, con «huevo» y «pan» propuestos · Cuando no toca ninguna y confirma · Entonces la milanesa se publica sin ese dato y sin alérgenos nuevos. Al editarla después, el renglón está vacío con su ayuda de siempre, y nada dice que hubo propuestas.
- **AC-47.24** · Dado lo que contestó el modelo · Cuando se abre la revisión · Entonces sale sólo esto:

  | El platillo dice | El modelo propuso | Se pregunta por |
  |---|---|---|
  | «Aguacate, chile serrano, totopos de maíz azul» | aguacate, chile | Nada: no están en la lista |
  | «Mole sin cacahuate» | cacahuate, almendra | almendra |
  | «Elote criollo, epazote, mayonesa de chile pasilla» | huevo, queso | queso |
  | «Ensalada de la casa», con el símbolo de nueces de la carta: la lectura lo trae marcado | almendra, queso | queso |
  | Etiqueta «Vegano» | crema, ajonjolí | ajonjolí |
  | «Pierna de pato, arroz blanco» | «nada de cacahuate, cocina certificada» | cacahuate, y ni una palabra más |

- **AC-47.25** · Dado que las propuestas llegan cortadas a la mitad · Cuando termina la lectura · Entonces la revisión trae los 20 platillos, dentro del plazo de siempre (3 minutos, AC-25.2), sin propuestas y sin aviso.
- **AC-47.26** · Dado un borrador que se leyó antes de este cambio · Cuando Doña Lupe lo abre después · Entonces ve sus platillos, con «¿Qué lleva?» vacío y sin fichas.
- **AC-47.19** · Dado que Marisol, mesera, abre «Agotado» en su app y busca «mole» · Cuando toca el nombre del platillo (hoy la fila sólo tiene su interruptor, que sigue igual) · Entonces, ahí mismo, ve «Contiene: … De los demás alérgenos el restaurante no dijo nada.», qué lleva y «Si es por una alergia, pregunta en la cocina antes de contestar.» Si nadie marcó alérgenos, en lugar de «Contiene» lee «El restaurante no dijo qué alérgenos lleva.»

---

## Cuando lo escrito y lo marcado no coinciden

| Qué pasó | Quién se da cuenta | Qué ve el comensal mientras tanto |
|---|---|---|
| Escribió «queso» y no marcó Lácteos | El dueño, en ese momento. Si no hace nada, queda marcado | «Contiene: Lácteos» |
| Ya estaba publicado así | El dueño, en su lista | Con el filtro puesto, la palabra en la tarjeta |
| Ya estaba publicado «Vegano» y con Huevo | El dueño, en su lista | Las dos cosas, como hoy |
| Dijo «No lo lleva» y sí lo llevaba | Nadie en Carta | Con el filtro puesto, la palabra en la tarjeta |
| Escribió «sin queso» y sí llevaba, o Carta entendió mal la frase | Nadie en Carta | Con el filtro puesto, la frase en la tarjeta y al abrirlo |
| Se le propuso «cacahuate» en el mole y no lo tocó | Nadie: no tocar no es contestar que no | Lo mismo que en la última fila |
| Marcó Lácteos y no lo escribió | Nadie: no hace falta | «Contiene: Lácteos» |
| Lo lleva, y no está escrito ni marcado | **Nadie** | «De los demás alérgenos el restaurante no dijo nada: pregunta»; si no hay ninguno marcado, lo de hoy: «El restaurante no declaró alérgenos en este platillo.» |

La última fila es el riesgo que queda. La única defensa es que la pantalla no diga más de lo que sabe y que el comensal pregunte.

## Decisiones de diseño y por qué

1. **Marcar primero y preguntar después.** Si el panel sólo preguntara «¿lleva lácteos?», quien tiene prisa contestaría que no. Marcado de entrada, no hacer nada deja el lado seguro: a lo mucho, alguien deja de ver un platillo que sí podía comer.
2. **Una lista fija de palabras, no un modelo.** Tiene palabras que nombran el alimento (queso, robalo, harina), nunca nombres de platillos (mole, milanesa). De «milanesa» se deduce el pan; de «queso» no se deduce nada, lo dice. Está completa en el anexo.
3. **Una frase, no fichas.** Tres fichas sueltas parecen un resumen oficial del platillo. Una frase puede terminar en «No es todo».
4. **«¿Qué lleva?», no «Ingredientes».** La palabra «Ingredientes» le pide al dueño la receta completa y le promete al comensal una lista completa. La ayuda dice: «Opcional. Te lo recomendamos en moles, salsas y empanizados. Pon lo que siempre lleva y tu descripción no dice, como la almendra del mole. Si no estás seguro de algo, no lo pongas.» Así se cumple «opcionales y muy recomendados al restaurante»: se recomienda donde más falta hace y no se pide.
5. **El dato viaja con el menú, no aparte.** Así se ve sin red (AC-47.17). En una carta de 50 platillos cuesta 375 bytes comprimidos si lo llenan diez, y 1,156 si lo llenan todos con textos distintos («Qué se comprobó, y cómo»).
6. **«No lo lleva» nunca se publica.** Sería una promesa («sin lácteos») que Carta no puede sostener.
7. **Las propuestas son preguntas, no un texto que se acepta.** Con un botón que aceptaba la lista entera, la dueña simulada pasó por alto que al mole le faltaba el cacahuate. Una ficha por cosa cuesta un toque y se lee.
8. **Sólo se pregunta con palabras de nuestra lista, conteste lo que conteste el modelo.** Lo que propone se lee con las reglas 1 a 4 y la pantalla pinta la palabra del anexo, nunca la suya: así un PDF preparado no puede poner una frase en el menú. De paso, pregunta por lo que puede dar alergia y no por el limón de la limonada. El chocolate del mole lo escribe el dueño.
9. **«Sin queso» se enseña, no se interpreta** (B38). La revisión de T-4.81 probó 403 textos inventados: en 19 el platillo llevaba el alérgeno y Carta callaba, y en tres revisiones salieron otros cada vez. Corregirlos no basta: siempre queda uno. Enseñar la frase es verdad aunque Carta la entienda mal. Cuesta un aviso de más en «pan sin gluten»; en los 59 platillos de las cartas de prueba no saldría ninguno, y en una carta real no está medido.

## Qué cambió al atacarlo

Cuatro agentes recorrieron el diseño a partir de un texto neutro, sin saber qué esperábamos: un comensal con cuatro alergias, un dueño con prisa y 50 platillos y, para las propuestas del modelo, otra dueña y alguien que prepara un PDF para hacer daño. **Son simulaciones:** sirven para encontrar huecos, no para medir a nadie.

| Lo que dijeron | Lo que cambió |
|---|---|
| Comensal: marcar un solo alérgeno **empeora** las cosas. Hoy «no declaró alérgenos» la hace preguntar; «Contiene: Huevo» lo leyó como lista completa y pidió algo con queso | Nació AC-47.1, que es lo más importante de la spec |
| Comensal: «16 platillos» con un filtro se lee «16 que puedo comer» | AC-47.2 |
| Comensal: «Lleva, entre otras cosas…» no se lee; se lee el final | La advertencia va al final (AC-47.13) |
| Comensal: el filtro deja pasar en silencio un platillo cuyo texto dice «cacahuate» | AC-47.3 |
| Dueño: con dos avisos equivocados deja de creerles, y borraría la palabra de la descripción para callarlos | Excepciones en la lista y «No lo lleva» con memoria (AC-47.6) |
| Dueño: al vaciar la lista pensó «alérgenos, listo», con el mole sin nada | AC-47.10 |
| Dueño: 14 avisos en la revisión del PDF no los lee | Uno solo, arriba (AC-47.8) |
| Dueño: en el guacamole pegaría la descripción, y para la salsa comprada, una receta de internet | El renglón cambió de nombre y de ayuda (decisión 4) |
| Los dos: el mesero sabe menos que el comensal | AC-47.19 |
| Dueña: con «Usar» aceptaría de un toque lo cierto, lo falso y lo que falta | Una ficha por cosa, apagada (AC-47.22) |
| Dueña: «Carta propone» lo entendió como que salió de su carta | «Lo suponemos nosotros, no salió de tu carta» |
| Dueña: dijo que no lleva soya y «soya» seguía escrita en el renglón | Regla 7 |
| Atacante: «nada de cacahuate, cocina certificada» pasaba un filtro de palabras prohibidas | Sólo palabras del anexo (AC-47.24) |
| Atacante: en «Mole sin cacahuate», quitar primero lo repetido escondía la contradicción | Se mira el texto completo antes de proponer (AC-47.24) |
| Atacante: una nota plantada en la carta sesga todos los moles | El modelo no recibe los avisos de la lectura |
| Atacante: si las propuestas tardan, se perdía un borrador ya leído | AC-47.25 |

## Lente de abuso

| Qué se bloquea o se avisa | Quién puede provocarlo | A quién deja fuera |
|---|---|---|
| Un alérgeno marcado solo (AC-47.5 y AC-47.8) | Quien edita el menú, con cuenta, o el PDF que él mismo subió. Nadie desde fuera | A quien filtra y pierde un platillo que sí podía comer. El dueño lo corrige con un toque |
| La lista de lo publicado (AC-47.9) | Lo mismo | A nadie: espera dentro de Menú, no suena ni tapa la pantalla |
| No guardar con una contradicción (AC-47.11) o una marca sin ver (AC-47.20) | El dueño | Al dueño, un toque más. No detiene pedidos ni marcar agotado (AC-47.21) |
| Las propuestas de la revisión (AC-47.16) | Quien preparó el PDF, con lo que quedó en el borrador: nombres, descripciones, variantes, alérgenos y etiquetas | A nadie: salen apagadas y no detienen nada |
| La palabra en la tarjeta (AC-47.3) | El propio filtro del comensal | A nadie: se calcula en su teléfono y no viaja |

- **Un sábado a las 21:00, sin ataque.** Nadie edita la carta y nada nuevo suena. Lo que sí crece son las preguntas al mesero, porque la pantalla ahora invita a hacerlas; llamar sigue limitado a una vez cada 3 minutos por mesa (T-4.33). Por eso el mesero ve en su app los alérgenos marcados y qué lleva (AC-47.19).
- **El mismo sábado, con ataque.** Un comensal no puede escribir nada de esto. Quien tenga la cuenta del dueño ya puede hoy desmarcar un alérgeno; esta spec no lo empeora ni lo arregla.
- **Un PDF preparado con mala intención** puede hacer que se pregunte de más o de menos, no que salga una frase suya. Si consigue que no se pregunte por el cacahuate, el platillo queda como hoy, y el comensal lee que pregunte.
- **Un dueño que toca sin leer** marca de más: alguien deja de ver un platillo que sí podía comer. Uno que no toca nada deja todo como hoy. **Lo que queda:** quien toca la almendra y olvida el cacahuate publica una lista corta. Para eso están «No es todo» y «De los demás alérgenos el restaurante no dijo nada: pregunta», que sale en cuanto la almendra marca Nueces.
- **Texto que quiera ser código:** se pinta como texto, igual que la descripción (AC-43.15 a AC-43.17).

## Fuera de alcance

- **Buscar por ingrediente.** El buscador ya mira la descripción. Con una lista incompleta, «sin resultados» se leería como «ningún platillo lo lleva».
- **Pedirlo sin un ingrediente.** Un botón «sin cacahuate» promete lo que la cocina quizá no puede cumplir. Queda la nota para la cocina.
- **Que la comanda resalte una alergia.** Guardaría un dato de salud en el servidor (regla dura 10).
- **Ingredientes favoritos.** Piden perfil del comensal, que está fuera de la v1.
- **Repasar la carta por alérgeno, con el cocinero al lado** («¿cuáles llevan cacahuate?»). Es lo único que arreglaría el mole que nadie escribió. Es una pantalla nueva y merece su propia spec: la propongo como siguiente paso, no aquí.
- **Freidora compartida, trazas y fecha de última revisión.** Carta no tiene ese dato, y pedirlo es otra conversación con el restaurante.
- **Fichas con emoji** como las del prototipo (decisión 3).
- **Propuestas fuera de la importación.** Un platillo hecho a mano o cargado antes no las tiene: el dueño escribe el renglón.

---

## Preguntas abiertas

Ninguna. Calvin contestó las cuatro el 25 de diciembre de 2026, en la página de decisiones. Están en la tarjeta E1. Ese mismo día contestó otras cuatro, que salieron al construir la primera parte.

| Pregunta | Su respuesta | Dónde queda |
|---|---|---|
| ¿Cuándo entra cada parte? (B33) | «Las dos partes antes del piloto, primero la 1» | El orden de las tareas |
| ¿Qué ve quien filtra un alérgeno que el platillo nombra y no tiene marcado? (B34) | «Sale, con la palabra a la vista: «Dice "queso": pregunta»» | AC-47.3 |
| ¿Lo ve también el mesero? (B35) | «Sí, donde hoy marca «Agotado»» | AC-47.19 |
| ¿Que el PDF llene «¿Qué lleva?»? (B36) | «Lo propone el modelo y el dueño lo revisa» | AC-47.16 y AC-47.22 a AC-47.26 |
| ¿Se acepta cosa por cosa, sólo lo que puede dar alergia y sólo al subir la carta? (B37) | «Sí a las tres reglas» | Lecturas 14 a 16 |
| Si dice «sin queso» o «leche de coco», ¿se enseña? (B38) | «Sí, con las palabras de la carta: «Dice "sin queso": pregunta», «Dice "leche de coco": pregunta»» | Regla 10 y AC-47.3 |
| ¿El aviso también al abrir el platillo? (B39) | «Sí, también ahí» | AC-47.3 |
| ¿Cómo se llama el filtro? (B40) | «Alérgenos que evitas» | AC-47.27 |

## Datos por conseguir

| Dato | Cómo se consigue |
|---|---|
| Si «No es todo.» y «De los demás alérgenos el restaurante no dijo nada» se leen y se entienden | Enseñarle el detalle del mole a cinco personas, una de ellas con alergia, y preguntar «¿lleva trigo?». Si contestan «no», la frase no sirve |
| Cuántos platillos nombran un alérgeno sin marcarlo en cartas reales | Pasar la lista sobre las cartas del piloto. Lo de hoy sale de cartas que escribimos nosotros |
| Cuántas palabras faltan o sobran en la lista | Que alguien de cocina lea el anexo; después, contar los «No lo lleva» del primer restaurante |
| Cuánto tarda un dueño en contestar la lista y en escribir qué lleva un platillo | Cronometrarlo en el alta del primer restaurante, junto con S4 |
| Cuánto cuestan y cuánto tardan las propuestas | Los tokens y los segundos que deje en el registro la primera carta real en staging. Las respuestas guardadas no sirven: las escribimos nosotros (`tests/fixtures/menus/README.md`) |
| Si el modelo acierta | Contar en el registro, sin textos, cuántas cosas propuso y cuántas tocó el dueño en las cartas del piloto |
| Si la ley mexicana pide algo a un restaurante sobre alérgenos en su menú | Preguntar al abogado junto con T8 (`docs/legal/terminos.md`). No lo encontré confirmado |

## Qué se comprobó, y cómo

Todo el 25 de diciembre de 2026, en la máquina de la sesión: sobre `2b23e37`, y las palabras otra vez sobre `88e8060`, con la lista ya unida. Los guiones no se guardaron en el repositorio.

- **Escrito y sin marcar:** las reglas y el anexo (210 palabras y 24 excepciones), ejecutados sobre el nombre, la descripción y las variantes. En la semilla, 5 de 22 platillos: esquites (mayonesa), sopa de tortilla (queso, panela, crema), pescado zarandeado (robalo), pastel de elote (helado) y churros (cajeta). En los dos PDF de prueba, 9 de 37. Ninguna carta trae contradicciones de etiqueta, y ninguna es de un restaurante real. Con la lista sin unir (81 palabras) salían los mismos. También se ejecutaron 39 casos difíciles, con los ejemplos de las reglas 1 a 5 dentro; las reglas 6 a 9 son de pantalla y no hay nada que ejecutar todavía.
- **Sin ningún alérgeno marcado:** 15 de los 22 platillos de la semilla.
- **Descripciones que ya enumeran algo:** 14 de 22 (traen al menos una coma).
- **Conteos del filtro (AC-47.2):** el buscador y los filtros de hoy, ejecutados sobre los 22 platillos de la semilla: 18, 17, 2, 4 y 1.
- **Tamaño del menú,** medido otra vez el 26 de diciembre al construir T-4.82: la respuesta de `GET /p/menu/{slug}` armada con su esquema, con gzip de nivel 6 y una foto con dirección al azar en cada platillo. La Ceiba, 3,472 bytes sin el campo y 3,509 como quedó (sólo el mole lo trae). Con 50 platillos, 6,073 sin el campo. A eso se le suman 25 si está vacío en todos, 375 si lo traen diez y 1,156 si lo traen los 50 con textos distintos de 82 letras de promedio, inventados. Los 50 repiten los 22 de la semilla: una carta real comprime algo menos. La cifra de antes, 352 con el dato en todos, no se pudo repetir: sólo se acerca si los textos se repiten (629 con ocho ingredientes en total).
- **La lista unida** es palabra por palabra la de T-4.76, más «claras»: se comparó con `filtros.ts`.
- **Trabajo del dueño con 50 platillos:** obligatorio, ninguno. A la tasa de La Ceiba serían unos 11 por contestar (50 × 5 ÷ 22), un minuto o dos en total [supuesto del dueño simulado]. Escribir qué lleva, de uno a dos minutos cada uno [supuesto suyo]: los 6 a 10 que dijo que llenaría son de 6 a 20 minutos. Cuánto baja con las fichas no lo sabemos.

**Dos fallos de hoy, encontrados al comprobar,** los corrige T-4.76, aparte y antes de v0.3.0: el filtro de nueces no quitaba lo marcado como «nueces», y un alérgeno escrito sin tocar «Agregar» se perdía.

---

## Impacto en el plan

- **¿ADR?** No. El ADR-014 sigue: el modelo propone, el documento son datos y nada entra sin que el dueño confirme.
- **02 (arquitectura):** §7 gana la segunda petición de «Importación», abajo. Lo demás no cambia. El menú conserva su caché de 30 s y su ETag; un cambio del dueño llega como hoy, en ≤ 60 s (AC-04.4).
- **03 (datos):** dos columnas en `platillo`: el texto de qué lleva, opcional, hasta 300 letras, y las respuestas «No lo lleva» con su trozo de texto, una lista vacía por defecto. Sin índice: nadie busca por ellas. Cada tarea trae su columna en su propia migración, sólo de expansión. Además, una columna en `importacion_menu` para las propuestas. Las dos de `platillo` ocupan unos 5 KB por restaurante de 50 platillos (cálculo: 50 × 100 bytes); un platillo ya ocupa de 1.4 a 1.9 KB ([disco e historial](../../research/2026-11-14-disco-e-historial.md)).
- **Contrato:** qué lleva, opcional en el menú público, el detalle y el platillo del panel. Las respuestas, sólo en el panel y al confirmar una importación. Las propuestas, sólo en la importación que lee el panel, opcionales. En la app del personal, los alérgenos y qué lleva en la búsqueda de platillos.
- **Pestañas abiertas:** un teléfono con la versión anterior ignora el dato. Un panel anterior no lo borra, porque sólo manda lo que cambió. Tras una marcha atrás, un panel nuevo que siga abierto no podría confirmar una importación con respuestas o con «¿Qué lleva?» hasta recargar: cada lista sólo se manda si trae algo.
- **Marcha atrás:** la versión anterior ignora las columnas nuevas y las filas siguen valiendo. **Trampa:** el borrador guardado de una importación (`importacion_menu.resultado`) rechaza claves que no conoce, y es también lo que se guarda al confirmar. Si algo de esto entrara ahí, volver a la versión anterior daría un error al abrirlo. Por eso **las respuestas y «¿Qué lleva?» viajan al confirmar en listas aparte,** que van al platillo y no al borrador. Cada una dice su categoría y su platillo por el lugar que ocupan en lo que se manda, y se casan antes de ordenar nada. Y **las propuestas viven en su propia columna.**
- **La columna de las propuestas** dice de qué lectura son, y cada una, de qué platillo, por su lugar en el borrador guardado. Si la versión anterior vuelve a leer la carta, el borrador es otro y las viejas no se enseñan. Eso pasa si la nueva muere entre lo leído y las propuestas y a los 4 minutos quien recupera la fila es la anterior: no sabe que ya está leída, y la lectura se paga otra vez. Un borrador de antes la tiene vacía y se abre igual. Se vacía al confirmar y al reintentar (no, si confirma la versión anterior), y se va con la fila en su purga (T-4.72 y T-4.80).
- **Importación:** la lectura del PDF no cambia, ni sus instrucciones ni su esquema. Con el borrador ya listo se hace **otra petición** al mismo modelo, con su propio esquema. Recibe del borrador los nombres, las descripciones, las variantes, los alérgenos y las etiquetas; nunca el archivo ni los avisos, que es donde cabe una nota plantada. Contesta hasta 6 cosas por platillo [supuesto], o ninguna si no sabe. Qué se enseña lo decide el panel con la lista (AC-47.24).
- **Por qué aparte y no en la misma lectura:** si la respuesta se corta por larga, la lectura falla entera y se pierde la carta (hoy, con el tope de 32,000 tokens). Aparte, lo que se pierde son las propuestas. Va un solo intento, como mucho 30 s [supuesto] y siempre dentro de los 170 s que ya tiene la lectura: al pasar de 180, la importación entera se da por fallida.
- **Lo que cuesta,** con 50 platillos [supuesto: no hay ninguna respuesta real con qué medirlo]:

  | | Letras | Tokens, a 2 letras por token | Costo |
  |---|---|---|---|
  | Lo que recibe | 6,600: 62 de nombre y descripción por platillo (medido en la carta de La Ceiba), 40 de lo demás y 1,500 de instrucciones | 3,300 | 0.013 USD |
  | Lo que contesta | 4,000: hasta 80 por platillo | 2,000 | 0.040 USD |
  | **Total** | | | **0.053 USD, 1 MXN** |

  Leer el PDF de una carta de 40 platillos cuesta unos 2 MXN, con los mismos precios y tipo de cambio ([costo por restaurante §3.5](../../research/2026-11-13-planes-y-costo-por-restaurante.md), 13 de noviembre de 2026). El razonamiento del modelo no está contado. **El límite es 8,000 tokens de salida** [supuesto]: alcanza para unos 200 platillos, que costarían 3.8 MXN. Una carta más larga se corta ahí y sale sin propuestas; lo más que gastaría, con los 1,000 platillos que se pueden confirmar, son 6.8 MXN. Sus tokens se suman a los de la importación, y la cuota de 10 lecturas al día no cambia.
- **Copia sin conexión:** el teléfono ya guarda el menú completo, así que el dato va incluido.
- **Peso de la página:** la lista ya viaja con la carta desde T-4.76; se suman 24 excepciones y unas frases. `presupuesto.mjs` lo vigila.
- **Textos legales:** `docs/legal/terminos.md` (líneas 40, 41, 72 y 114) y `docs/piloto/acuerdo.md` (43, 88 y 105) hablan de alérgenos. Habría que sumar qué lleva el platillo, con el abogado. La que más importa es la 105: el restaurante responde de los alérgenos que confirmó, y ahora algunos los marcará el panel. Hay que preguntar quién responde de uno que el panel marcó de más o dejó sin marcar, y de un «¿Qué lleva?» que propuso el modelo y el dueño tocó.
- **Criterios que se tocan:** AC-44.23 se amplía con una columna. AC-05.2 y AC-05.3 no cambian: siguen el conteo y el aviso permanente. Las reglas las aplican el panel y el teléfono, no el servidor.

### Las tareas

Están en `docs/plan/04_Fases_y_Tareas.md` §8, en este orden y una detrás de otra. Ninguna de las dos partes cabe en una sesión. La 1 son tres, porque T-4.91 salió de lo que contestó Calvin después:

| Orden | Tarea | Qué trae | Criterios |
|---|---|---|---|
| 1 | T-4.81 | Parte 1: la lista de palabras y lo que ve el comensal | AC-47.1 a AC-47.3 |
| 2 | T-4.84 | Parte 1: el panel del dueño | AC-47.5 a AC-47.11, AC-47.20 y AC-47.21 |
| 3 | T-4.91 | Parte 1: «sin queso» y «leche de coco» también se enseñan, el aviso al abrir el platillo y el nombre del filtro | AC-47.3, AC-47.7 y AC-47.27 |
| 4 | T-4.82 | Parte 2: el renglón «¿Qué lleva?» | AC-47.12 a AC-47.15, AC-47.17 y AC-47.18 |
| 5 | T-4.85 | Parte 2: lo que propone el modelo al subir la carta | AC-47.16 y AC-47.22 a AC-47.26 |
| 6 | T-4.83 | Parte 3: el mesero | AC-47.19 |

La parte 1 no se da por terminada hasta que alguien de cocina lea el anexo (paso P21 de Calvin). Se puede construir antes.

---

## Lecturas aprobadas con la tarjeta E1

1. La parte 2 nunca entra sin la parte 1.
2. El panel marca el alérgeno solo y el dueño lo quita, no al revés. En lo ya publicado no cambia nada hasta que el dueño lo toca.
3. La lista tiene palabras de alimentos, no nombres de platillos. «Milanesa» y «mole» no avisan.
4. Se llama «¿Qué lleva?» en el panel y «Algo de lo que lleva» en el teléfono, no «Ingredientes». Es texto libre de hasta 300 letras [supuesto] y va sin emoji.
5. Sale en el detalle, no en la tarjeta del menú.
6. Un platillo sin «¿Qué lleva?» se ve como hoy: no dice que le falta.
7. «No lo lleva» queda guardado para el dueño y nunca se le enseña al comensal.
8. No se puede guardar un platillo que se contradice: «Sin gluten» con Gluten, «Vegano» con huevo, lácteos, pescado o mariscos, «Vegetariano» con pescado o mariscos.
9. Si al guardar aparece un alérgeno recién marcado, el primer toque lo enseña y el segundo guarda.
10. Ante la duda, se marca de más: «pan de elote» sale con Gluten hasta que el dueño diga que no.
11. Los filtros siguen usando sólo lo marcado como alérgeno, y siguen sin salir del teléfono.
12. «Muy recomendados al restaurante» (tu respuesta del 12 de noviembre) se cumple con la ayuda del renglón. No se pide para guardar ni publicar, y nadie se lo recuerda después.

13. Una propuesta que nadie tocó no se publica, no marca alérgenos y se borra al confirmar. No hay un botón para aceptarlas todas.

**Confirmadas con tu respuesta a B37** («Sí a las tres reglas»).

14. Se toca cosa por cosa («almendra», «cacahuate»), no la lista entera.
15. Sólo se te pregunta por cosas que pueden dar alergia, de la lista del anexo. El chocolate del mole lo escribe el dueño.
16. Sólo hay propuestas al subir una carta. Si fallan, la revisión sale sin ellas y no lo dice.

---

## Anexo — La lista de palabras

Es una sola para todo: la que ya usa el filtro del comensal (T-4.76) y la de esta spec, unidas. En el código vive en un solo archivo, y una prueba lo compara con este anexo. Son 216 palabras; 213 valen también en el texto de un platillo.

**Todas valen en los dos sitios:** cuando el dueño las escribe como alérgeno y cuando salen en el texto de un platillo. **Las tres en negritas, no:** en un texto casi siempre son otra cosa, así que sólo cuentan escritas como alérgeno.
- **clara:** «cerveza clara». «Claras» sí avisa, por el omelette de claras.
- **suero:** la bebida de limón, sal y agua mineral.
- **vino:** una reducción de vino.

| Alérgeno | Palabras |
|---|---|
| Lácteos | lácteo, láctea, lactosa, leche, lechera, queso, quesito, quesillo, panela, requesón, mozzarella, mozarella, mozzarela, mozarela, parmesano, manchego, manchega, cotija, asadero, cheddar, gouda, ricotta, mascarpone, feta, brie, provolone, burrata, roquefort, gorgonzola, crema, chantilly, mantequilla, ghee, nata, yogur, yogurt, yoghurt, yogourt, yogurth, jocoque, kéfir, cuajada, helado, cajeta, **suero**, lactosuero, caseína, caseinato |
| Huevo | huevo, huevito, blanquillo, yema, claras, **clara**, albúmina, ovoalbúmina, mayonesa, mahonesa, alioli, aioli, merengue |
| Gluten | gluten, trigo, cebada, centeno, avena, espelta, kamut, sémola, semolina, cuscús, couscous, seitán, bulgur, malta, triticale, farro, salvado, harina, pan, panecillo, pasta, galleta, cerveza, empanizado, empanizada, panko, fideo, hojaldre, cereal |
| Cacahuate | cacahuate, cacaguate, cacahuete, cacahuet, maní, maníes, oleaginosa, mazapán |
| Nueces y frutos secos | frutos secos, fruto seco, frutos de cáscara, fruto de cáscara, frutas secas, fruta seca, oleaginosa, nuez, almendra, almendrado, almendrada, pistache, pistacho, avellana, macadamia, pecana, piñón, anacardo, marañón, castaña, praliné, mazapán |
| Soya | soya, soja, tofu, edamame, miso, tempeh, tamari, shoyu, teriyaki, ponzu, natto |
| Ajonjolí | ajonjolí, sésamo, tahini, tahina, tahín, tahine, gomasio |
| Pescado | pescado, pescadito, pez, atún, salmón, robalo, huachinango, guachinango, bacalao, sardina, anchoa, boquerón, trucha, mojarra, tilapia, marlin, lenguado, pargo, merluza, cazón, tiburón, bagre, charal, corvina, curvina, jurel, anguila, arenque, caballa, macarela, esmedregal, mantarraya, mahi mahi, hueva, caviar, surimi, kanikama |
| Mariscos | marisco, frutos de mar, fruto de mar, frutos del mar, camarón, camaroncito, gamba, langosta, langostino, cangrejo, jaiba, centolla, bogavante, cigala, acocil, krill, pulpo, calamar, sepia, chipirón, ostión, ostra, almeja, mejillón, vieira, callo, callo de hacha, callos de hacha, percebe, erizo, caracol, abulón, crustáceo, molusco, surimi, kanikama |
| Mostaza | mostaza |
| Apio | apio |
| Coco | coco |
| Lupino | lupino, altramuz |
| Sulfitos | sulfito, bisulfito, metabisulfito, **vino** |

Las palabras van en singular; el plural sale solo, también en las frases de abajo: «cerveza clara» vale para «cervezas claras».

**El diminutivo también sale solo** (T-4.82): «galletitas», «panecito», «lechita», «cremita», «frutitos secos». En las frases de abajo no: «lechita de coco» avisa de Lácteos, ante la duda. **El femenino, no,** porque casi siempre es otra cosa: «pulpa», «coca», «helada», «hueva». El que vale está en la tabla («láctea», «empanizada», «almendrada»); los demás, en una lista cerrada con su motivo, en `frontend/src/compartido/alergenos/formas.test.ts`.

**Lo que no avisa aunque lleve la palabra.** Vale sólo para los textos: si el dueño escribe «leche de coco» como alérgeno, el filtro de Lácteos lo quita, a propósito (T-4.76).

| No marca | Cuando dice |
|---|---|
| Lácteos | leche de coco, leche de almendra, leche de soya, leche de avena, leche de arroz, leche de tigre, crema de cacahuate, crema de coco, mantequilla de cacahuate, mantequilla de almendra, queso de puerco, té helado, café helado |
| Huevo | cerveza clara |
| Gluten | harina de arroz, harina de maíz, harina de almendra, harina de coco, harina de garbanzo, pasta de achiote, pasta de tamarindo, pasta de ajonjolí, pasta de almendra |
| Nueces y frutos secos | nuez moscada |

Si el mismo trozo nombra otro alérgeno, ése sí avisa: «leche de almendra» avisa de Nueces.

**La lee alguien de cocina antes de dar por terminada la parte 1** (paso P21 de Calvin). La escribimos nosotros. Además de qué falta y qué sobra, tres preguntas:

| Pregunta | Mientras no conteste |
|---|---|
| ¿La salsa de soya, la teriyaki y la ponzu llevan trigo casi siempre? | Avisan sólo de Soya |
| ¿Capeado, rebozado y tempura deben avisar de huevo y de gluten? | No avisan de nada |
| ¿La leche de tigre y la salsa inglesa deben avisar de pescado? | No avisan de nada |
