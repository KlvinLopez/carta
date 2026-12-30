# Spec 012 — Pedir como en el prototipo

**Fecha:** 2026-12-30 · **Estado:** borrador · **Pedida por:** Calvin (30 de diciembre de 2026, al comparar el prototipo con Carta pantalla por pantalla) · **Historia:** US-50 (nueva) · **Maqueta:** [`maqueta/index.html`](maqueta/index.html), con sus [capturas](maqueta/capturas/)

---

## 0. En una página

Pediste que pedir en Carta se vea y se sienta como en el prototipo. Esto lo propone completo, con una maqueta que se toca. Ábrela en tu teléfono y pide un mole.

En el teléfono, la franja oscura de arriba no es de Carta. Sirve para saltar de pantalla y para hacer lo que harían los demás: que Carla confirme o que Marisol toque «Atender». En la laptop, eso va a la izquierda, y a la derecha se ve la pantalla de hoy.

**Lo que ya decidiste (30 de diciembre) y así quedó**

| Tú dijiste | Cómo queda |
|---|---|
| Las dos formas de agregar | Un «+» en cada platillo del menú, y también al abrir el platillo |
| Al abrir el platillo, menos cosas apiladas | Cantidad y «Agregar» en un solo renglón. «Ver mi orden» es una bolita que flota: sigue ahí aunque deslices |
| «Mi orden» como página completa, dentro de «Mi mesa» | «Mi mesa» es una página: arriba la gente, abajo «Mi orden» con la foto de cada platillo |
| La hoja que sube también se queda | «¿Qué necesitas?» sube desde abajo cuando tocas la campana |
| «Llamar al mesero» y «Agregar a alguien», en otro lado | La campana va arriba. «Agregar a alguien» es un círculo con una persona y un «+», al final de la fila de la gente |
| Al llamar al mesero, se va «Confirmar» y queda el aviso | Cuando la orden sale, el botón desaparece y queda el aviso |
| «Tu comida llegó» y el pago, como el prototipo | Tres pasos y «Comida entregada». La cuenta es una página, con la propina y el total |

**Lo que falta que decidas.** Cinco preguntas, al final. Cada una se ve en la maqueta con un interruptor.

1. ¿Qué hace un segundo toque en el «+»? Recomiendo que agregue otro.
2. ¿Dónde cierra su cuenta quien se va antes de que llegue la comida? Recomiendo que en la hoja de la campana.
3. ¿La nota y la cantidad se ven siempre o al tocar el platillo? Recomiendo que al tocarlo.
4. Si alguien llama al mesero sin haber confirmado, ¿se va «Confirmar»? Recomiendo que no.
5. ¿Qué quieres de la lista para la app del mesero? Recomiendo tres cosas.

**Tamaño.** Ocho tareas para quien come y una para la app del mesero. Ninguna toca el servidor ni la base. Si algo sale mal, basta con volver a la versión anterior.

**Cuándo. Lo decides tú, en tu página de decisiones.** La v0.3.0 no espera esto. **Recomiendo que entre después de ella y antes del primer restaurante real**, por tres razones:

- El personal le explica a cada mesa cómo se pide. Cambiarlo con el piloto andando obliga a aprenderlo dos veces.
- El piloto mide cómo se pide. Cambiarlo a la mitad junta dos productos en un mismo número.
- Una de esas medidas, M2, cambia de sentido con el «+» (lectura 13).

Si hay prisa, la app del mesero puede ir después. Lo de quien come va junto.

---

## Problema

Viernes, 21:00, La Ceiba. Ana quiere un mole y una ensalada, y Beto unas enchiladas.

**Agregar cuesta tres toques por platillo.** Ana abre el mole, toca «Agregar» y regresa al menú. Luego otra vez con la ensalada. En el prototipo es un toque.

**Lo importante se pierde entre botones.** En «Mi orden» hay cuatro botones del mismo ancho, uno sobre otro: confirmar, llamar al mesero, agregar a alguien y cerrar la cuenta. Los platillos no tienen foto y cada uno enseña siempre su campo de nota, así que con dos platillos «Confirmar» ya queda pegado al borde de abajo.

**Después de confirmar, no se siente que pasó algo.** «En preparación» es un renglón con una línea que brilla. «Servida» es el mismo renglón con otra palabra.

**«Ya pagué» no se ve.** Al cerrar la cuenta, el botón queda debajo de la propina, fuera de la pantalla de un teléfono de 390 × 844. (Visto en las capturas de hoy.)

## Resultado esperado

Ana pide desde el menú, sin salir de él. En «Mi mesa» ve quién está y qué lleva cada quien, y cada pantalla tiene, como mucho, un botón principal: el que toca en ese momento.

**Señales**

- Pedir tres platillos pasa de 9 toques a 3. (Contado en las pantallas de hoy: abrir, agregar y volver, tres veces.)
- Ninguna pantalla tiene más de un botón principal ni más de dos botones apilados.
- El menú tarda lo mismo en verse (AC-01.1: 3 s con 4G).

## Historia

> Como persona que come con otras, quiero pedir desde el menú y ver en una sola página quién está listo, qué pedí y en qué va, para no tener que buscar entre botones ni preguntarle al mesero.

## Criterios de aceptación (EARS)

### Agregar

- **AC-50.1** — CUANDO quien arma su orden toque «+» en un platillo del menú, EL sistema DEBERÁ agregarlo a su orden, enseñar en ese mismo renglón cuántos lleva y dejar el menú donde estaba. *(Qué hace el segundo toque: [ACLARAR-1].)*
- **AC-50.2** — SI hay algo que preguntar de ese platillo por los alérgenos que la persona evita (AC-47.3), ENTONCES EL sistema NO DEBERÁ agregarlo con un toque desde el menú: en lugar del «+» DEBERÁ ofrecer abrirlo, donde el aviso está junto al botón de agregar.
- **AC-50.3** — MIENTRAS un platillo no se pueda pedir (agotado, orden ya confirmada, cuenta cerrada, o sin red y sin mesa), EL sistema NO DEBERÁ enseñar el «+».
- **AC-50.4** — MIENTRAS la persona sólo haya escaneado y no esté en la mesa, EL sistema DEBERÁ dejarle usar el «+» y guardar lo que arme sólo en su teléfono (AC-42.1).
- **AC-50.5** — SI un toque en «+» no se pudo guardar, ENTONCES EL sistema DEBERÁ decirlo sobre la barra de abajo y regresar el número a lo último que sí quedó. SI no se sabe si quedó (sin red o sin respuesta), NO DEBERÁ decir que no se agregó, y DEBERÁ corregir el número en cuanto vuelva a leer la orden.
- **AC-50.6** — CUANDO se abra un platillo, EL sistema DEBERÁ enseñar la cantidad y «Agregar» en un solo renglón, siempre a la vista, y su orden como un botón redondo con el número de piezas, que flota a la vista aunque la persona deslice, sin impedir que lea completo lo que hay que preguntar.
- **AC-50.7** — MIENTRAS la persona esté en el menú, EL sistema DEBERÁ enseñar abajo una barra que lleva a «Mi mesa»: con cuántos platillos lleva y cuánto suman si está pidiendo, y si no, en qué va lo último que pidió.

### Mi mesa

- **AC-50.8** — CUANDO la persona toque la barra o el botón redondo, EL sistema DEBERÁ abrir «Mi mesa» como página completa; y al regresar, el menú DEBERÁ estar donde lo dejó.
- **AC-50.9** — MIENTRAS la mesa esté pidiendo, EL sistema DEBERÁ enseñar a cada persona con su marca de lista, una barra que avanza con cuántas van listas, y la orden propia con la foto, la cantidad, el precio y la nota de cada platillo.
- **AC-50.10** — CUANDO la persona toque a otra de la mesa, EL sistema DEBERÁ enseñar la orden de esa persona en el lugar de la suya, sólo para verla.
- **AC-50.11** — CUANDO la persona confirme y falten otras, EL sistema DEBERÁ cambiar «Confirmar» por a quién se espera y ofrecer «Cambiar orden».
- **AC-50.12** — CUANDO salga la orden de la mesa, EL sistema DEBERÁ quitar «Confirmar» y enseñar en su lugar que el mesero ya tiene el aviso, con un botón para ver en qué va. *(Si alguien llama sin que haya salido: [ACLARAR-4].)*
- **AC-50.13** — EL sistema DEBERÁ ofrecer «Agregar a alguien» como un botón redondo al final de la fila de la gente, a la vista aunque la fila no quepa.
- **AC-50.14** — CUANDO la persona toque la campana, EL sistema DEBERÁ subir una hoja con lo que puede pedir, y sólo llamar al mesero cuando ahí toque «Llamar al mesero».
- **AC-50.15** — MIENTRAS corra la espera de 3 minutos entre llamadas (AC-12.3), EL sistema DEBERÁ decir que el mesero ya está avisado y cuánto falta para poder llamar otra vez.

### Después de pedir

- **AC-50.16** — MIENTRAS haya una orden enviada sin terminar, EL sistema DEBERÁ enseñar en cuál de tres pasos va (enviada, en la cocina, servida), con lo que la persona pidió en ella.
- **AC-50.17** — EL sistema NO DEBERÁ enseñar minutos que faltan, un porcentaje de avance de la comida ni el nombre de quien viene, porque no los sabe.
- **AC-50.18** — SI la persona tiene varias órdenes enviadas, ENTONCES EL sistema DEBERÁ enseñar en grande la más reciente y las demás en un renglón cada una con su paso.
- **AC-50.19** — CUANDO le hayan servido todo lo que pidió, EL sistema DEBERÁ decirle «Comida entregada» y ofrecerle pedir algo más y cerrar su cuenta.
- **AC-50.20** — MIENTRAS no le hayan servido todo, EL sistema DEBERÁ dejarle cerrar su cuenta sin ponerlo como botón principal. *(Dónde: [ACLARAR-2].)*

### La cuenta

- **AC-50.21** — CUANDO la persona vaya a cerrar su cuenta, EL sistema DEBERÁ enseñarle en una página lo que pidió, la propina y el total, con un solo botón al pie que dice cuánto va a pagar.
- **AC-50.22** — MIENTRAS su cuenta esté cerrada y nadie haya validado el pago, EL sistema DEBERÁ enseñar en una página el total en grande, la frase para pagar (AC-37.10) y «Ya pagué», las tres a la vista sin bajar.
- **AC-50.23** — CUANDO el personal valide el pago, EL sistema DEBERÁ enseñar «¡Buen provecho!», quién lo validó y cuánto fue.

### En todas

- **AC-50.24** — EL sistema DEBERÁ conservar cada aviso y cada acción que hoy tienen «Mi orden», la cuenta y sus barras, en el lugar que dice la tabla «Dónde queda cada cosa».
- **AC-50.25** — MIENTRAS haya un aviso de la mesa («Entró Beto»), EL sistema DEBERÁ dejar que se toquen la flecha de regreso y la campana.
- **AC-50.26** — CUANDO algo cambie solo en una de estas páginas, EL sistema NO DEBERÁ hacer caso, durante 600 ms [supuesto, el mismo de hoy], a un toque que iba a lo que estaba antes en ese lugar.
- **AC-50.27** — EL sistema DEBERÁ dejar usar estas páginas en un teléfono de 320 px de ancho, con la letra al doble y con el teclado abierto, sin cortar textos ni tapar el botón que sigue.

La app del mesero no tiene criterios todavía: se escriben cuando contestes [ACLARAR-5].

## Escenarios

- **AC-50.1** · Dado Ana en la mesa 7, a la mitad de «Platos fuertes» · Cuando toca «+» en el mole · Entonces el renglón dice 1, la barra dice «1 platillo · $385.00» y el menú no se movió.
- **AC-50.2** · Dado Beto con el filtro «Lácteos» puesto · Cuando llega a la sopa de tortilla, que dice «Dice "queso": pregunta» · Entonces ese renglón trae «Ver» en vez de «+»; al abrirla lee el aviso junto a «Agregar».
- **AC-50.3** · Dado el pulpo agotado · Entonces no tiene «+» y dice «Agotado hoy». Y dado Ana con su orden confirmada · Entonces ningún platillo tiene «+» y la barra dice «Orden confirmada».
- **AC-50.4** · Dado Carla, que sólo escaneó la mesa 7 · Cuando toca «+» en el flan · Entonces la barra dice «1 platillo · $95.00» con «Unirme a la mesa 7», y Marisol no recibe nada.
- **AC-50.5** · Dado Ana con 1 mole y sin señal · Cuando toca «+» otra vez · Entonces ve 2, luego lee «Sin conexión…» sobre la barra y el número vuelve a 1. Si ese mole sí había llegado, al volver la red el número dice 2.
- **AC-50.6** · Dado Ana con dos platillos · Cuando abre el pescado · Entonces abajo ve «− 1 +» junto a «Agregar · $340.00», y arriba a la derecha un botón redondo con un 2, que sigue ahí al bajar a leer los alérgenos.
- **AC-50.7** · Dado que la primera orden ya está en la cocina · Cuando Ana mira el menú sin agregar nada · Entonces la barra dice «Mi mesa · En la cocina».
- **AC-50.8** · Dado Ana viendo los postres · Cuando abre «Mi mesa» y regresa · Entonces sigue en los postres.
- **AC-50.9** · Dado Ana, Beto y Carla, con Beto confirmado · Entonces Ana ve a Beto con su palomita, la barra a un tercio, «1 de 3 listos» y su mole con foto, «$385.00» y «Sin ajonjolí».
- **AC-50.10** · Dado Ana en «Mi mesa» · Cuando toca a Beto · Entonces lee «La orden de Beto» con sus enchiladas y su nota, sin botones para cambiarla.
- **AC-50.11** · Dado que falta Carla · Cuando Ana confirma · Entonces abajo dice «Esperando a Carla…» y «Cambiar orden».
- **AC-50.12** · Dado que Carla confirma · Entonces a los tres les aparece «Tu mesero ya tiene la orden» y ninguno ve «Confirmar».
- **AC-50.13** · Dado que llega Diego · Cuando Ana toca el círculo con la persona y el «+» · Entonces ve el código y las seis cifras para Diego, como hoy.
- **AC-50.14** · Dado Ana en el menú · Cuando toca la campana sin querer · Entonces sube la hoja y nadie va a su mesa; si ahí toca «Llamar al mesero», Marisol recibe la llamada.
- **AC-50.15** · Dado que Beto llamó hace 1 minuto · Cuando Ana toca la campana · Entonces lee «Mesero avisado · otra llamada en 2:00».
- **AC-50.16** · Dado que Marisol toca «Atender» · Entonces Ana ve encendido «En la cocina», y debajo su mole y su ensalada.
- **AC-50.17** · Dado el mole en la cocina hace 20 minutos · Entonces Ana ve que se está preparando y ningún número de minutos.
- **AC-50.18** · Dado las entradas servidas y los postres recién enviados · Entonces Ana ve los postres en grande y un renglón «Orden 1 · Servida».
- **AC-50.19** · Dado que Marisol toca «Servida» · Entonces Ana lee «Comida entregada», con «Pedir algo más» y «Cerrar mi cuenta».
- **AC-50.20** · Dado Beto, que pidió sólo una cerveza y se va antes de que Marisol toque «Servida» · Entonces puede cerrar su cuenta desde la hoja de la campana.
- **AC-50.21** · Dado Ana con $490 y 15 % de propina · Entonces ve consumo $490.00, propina $73.50, total $563.50, y el botón dice «Cerrar mi cuenta · $563.50».
- **AC-50.22** · Dado Ana con la cuenta cerrada en un teléfono de 390 × 844 · Entonces ve $563.50, «Enséñale esta pantalla a tu mesero para pagar.» y «Ya pagué» sin mover la pantalla.
- **AC-50.23** · Dado que Marisol valida · Entonces Ana lee «¡Buen provecho!», «Marisol validó tu pago. ¡Gracias!» y $563.50.
- **AC-50.24** · Dado que la cuenta de Dani quedó en la mesa con $130 · Cuando Ana abre «Mi mesa» · Entonces ve arriba «La cuenta de Dani quedó en la mesa: $130.00» y «Yo pago la de Dani».
- **AC-50.25** · Dado que entra Beto mientras Ana ve el mole · Entonces «Entró Beto» sale debajo de la flecha, y Ana puede regresar sin contestarlo. *(Hoy la tapa: al retratar las pantallas para esta spec, la flecha no se pudo tocar hasta contestar el aviso.)*
- **AC-50.26** · Dado Ana a punto de tocar «Cambiar orden» · Cuando Carla confirma y en ese lugar aparece otro botón · Entonces ese toque no hace nada.
- **AC-50.27** · Dado un teléfono de 320 px con la letra al doble · Entonces «− 1 +» y «Agregar» se acomodan en dos renglones y se leen completos.

## Dónde queda cada cosa

Es la lista completa de lo que hoy tienen las hojas y las barras. AC-50.24 la hace obligatoria: lo que no esté en su lugar es un error.

**«Mi orden»**

| Hoy | Dónde queda |
|---|---|
| Título y «×» | Página «Mi mesa», con flecha al menú |
| «N de M listos» (AC-11.6) | Debajo de la gente, con la barra. Se va cuando sale la orden, como decidiste en B59 |
| Los círculos de la gente; tocar uno enseña su orden | Más grandes, con su palomita, en una fila que se desliza. Su orden sale en el lugar de la mía |
| «Ya confirmó su orden», «Todavía no agrega nada», «No va a pedir en esta ronda» | Debajo de su nombre, al tocarlo |
| Abrir un platillo desde la orden de otra persona (AC-09.1) | Tocando su renglón |
| Avisos de algo que no se pudo (sin red, agotado, cambió el precio, más de 40 piezas) | Arriba de «Mi orden»; en el menú, sobre la barra |
| «La última nota de … no se guardó. Dísela a tu mesero.» | Arriba de todo, hasta «Entendido» |
| La cuenta que quedó en la mesa y «Yo pago la de Ana» | Arriba de «Mi orden» |
| Nombre y precio de cada platillo | Igual, ahora con foto |
| «−», cantidad, «+», «Quitar» | En su platillo: [ACLARAR-3] |
| La nota, «La leen tu mesa y el personal» y «Máximo 140 letras: sobran N» | Junto a su campo: [ACLARAR-3]. Una nota escrita se lee siempre en el renglón |
| La frase legal junto a la nota (AC-49.12) | Junto al campo, cuando se publiquen los textos |
| «Todavía no has agregado nada» | «Tu orden está vacía», con «Explorar el menú» |
| Subtotal | A la derecha del título «Mi orden» |
| «Confirmar mi orden» | Abajo, siempre a la vista, con el total |
| «Tu orden está confirmada…» y «Deshacer confirmación» | Abajo: «Esperando a Carla…» y «Cambiar orden» |
| «No voy a pedir» y su «Deshacer» (AC-11.5) | Con la orden vacía, debajo de «Explorar el menú» |
| «Tu ronda ya salió. ¿Quieres algo más?» y «Pedir otra vez» | «Pedir algo más», mientras se cocina y al servir |
| «Ronda 1: En preparación» y su brillo | Los tres pasos |
| Lo que pedí en cada ronda, lo cancelado tachado y «Lo tuyo» (AC-12.7) | Debajo de los pasos, con foto |
| «Llamar al mesero» y su cuenta atrás | La campana; mientras se cocina, un botón abajo |
| «Agregar a alguien» | El círculo al final de la gente |
| «Cerrar mi cuenta» | Principal con la comida entregada. Antes: [ACLARAR-2] |
| «Mis ajustes» | Al final de «Mi mesa» y al pie del menú |
| Lo armado sin estar en la mesa y «Unirme a la mesa» | La misma página, sin gente, con «Unirme a la mesa 7» abajo |
| El confeti al servir | Igual |

**La cuenta**

| Hoy | Dónde queda |
|---|---|
| Lo que pedí, con «tu parte de» y lo cancelado | Tarjeta «Mi orden», abierta; se puede plegar |
| «¿Dejas propina?», 10, 15, 20, «Sin propina», «Otra», y que Carta no cobra | Tarjeta de la propina, con el monto en grande. Nada elegido de antemano, salvo la que la persona fijó (AC-37.1) |
| Consumo, propina y total; «Es un total estimado» | Tarjeta vino |
| «Tienes platillos sin confirmar…» y sus tres salidas | Una hoja, al tocar «Cerrar mi cuenta» |
| «Seguir pidiendo» | La flecha de regreso y un enlace debajo del botón |
| La cuenta que quedó en la mesa, «Yo pago la de Ana», «El total cambió…», «Intentar ahora», «Ya no quiero pagarla» | La misma página, en el lugar de la propina, hasta que se resuelva |
| Quién cerró la cuenta, «Ya no puedes pedir…», «Lo que no habías confirmado no se pidió» | Cuenta cerrada, arriba |
| «Enséñale esta pantalla a tu mesero para pagar.» | Junto al total en grande |
| «Ya pagué» y «Ya avisaste que pagaste» | Abajo, siempre a la vista |
| «Cambiar mi propina» | Debajo del total; se abre al tocarla |
| Llamar al mesero | La campana |
| «Marisol validó tu pago. ¡Gracias!» | Página «¡Buen provecho!» |
| Que se abra sola si el personal la cierra (AC-29.19) | Igual, como página |
| Avisos de que no hay red | Arriba |

**Lo demás**

| Hoy | Dónde queda |
|---|---|
| Barras «Mi orden · 2 · $490», «Mi cuenta · $563.50» y «Unirme a la mesa 7» | Una sola barra que cambia con lo que toca |
| «Mi mesa», arriba en el menú, que lleva a la bienvenida | Ahí va la campana. A «Mi mesa» se llega por la barra |
| Bienvenida: «Estás en la mesa 7», cambiar mi nombre, cuántas personas hay | Se queda como pantalla de llegada. Cambiar mi nombre también está en «Mi mesa», al tocar mi círculo |
| «Entró Beto», «No lo conozco», «¿Lo sacamos?», platillos que no subieron | Arriba, como hoy, sin tapar la flecha ni la campana |
| Al abrir el platillo: «Dice "queso": pregunta», agotado, cuenta cerrada, qué falló | Donde están, junto al botón de agregar |

Nada se quedó sin lugar.

**Lo que está en camino y toca las mismas pantallas**

Tres tareas, ajenas a esta spec, traen textos nuevos a estas pantallas. (Revisado el 30 de diciembre: las dos primeras en sus ramas; la tercera, en la tarjeta B64.)

| Tarea | Qué trae | Dónde queda aquí |
|---|---|---|
| **T-4.142** | «No sabemos si tu orden quedó confirmada…» y «No sabemos si quedó tu «No voy a pedir»…» | Arriba de «Mi orden», y se quitan solos cuando se sabe |
| | «No sabemos si tu mesero recibió el aviso…» | En la hoja de la campana, que sigue abierta: no sale «Mesero avisado» |
| | «Mole negro ya no está en tu orden», con lo que pasó con su nota | Arriba de «Mi orden» |
| **T-4.145** | De qué restaurante es la mesa, dicho por el servidor | El nombre en el menú y en «Mi mesa» («Mesa 7 · La Ceiba») sale de ahí, no de lo guardado en el teléfono |
| **T-4.146** (AC-34.7) | Una pestaña de la mesa de antes no hace nada en la de ahora: «Ahora estás en la mesa 5 de La Ceiba. Lo que acabas de tocar no se hizo.» | Arriba, en la página donde esté la persona, sin tapar la flecha ni la campana. Vale también para el «+» |

## Lente de abuso

| Punto | Quién lo provocaría | A quién dejaría fuera | Qué lo impide |
|---|---|---|---|
| La campana a la vista en todas las páginas | Un niño que la toca muchas veces | A Marisol, que iría de balde | Un toque sólo sube la hoja. Y una llamada cada 3 minutos por mesa, como hoy (A7) |
| La campana, desde fuera | Alguien con la foto del QR | A Marisol | Quien sólo escaneó no la ve ni puede llamar (A14) |
| Agregar con un toque | Alguien que quiere llenar la cocina | A la cocina | Nada sale sin confirmar; máximo 40 piezas por persona; «Confirma en la mesa» con más de 12 (AC-42.21, AC-42.22) |
| Muchos toques seguidos en «+» | Un dedo rápido | Sólo a esa persona, unos segundos | El límite de hoy es por persona. Lee «Vamos un poco rápido» |
| La nota de otra persona, más a la vista | Alguien de la misma mesa | — | Es lo decidido en B27, y el campo lo sigue diciendo |

**Un sábado lleno:** agregar manda lo mismo que hoy, un aviso por platillo. Confirmar, llamar y cerrar no cambian.

## Fuera de alcance

Esto sí está en el prototipo y no entra, porque la v1 no lo hace: pagar dentro de la app, método de pago y recibo; calificar platillos o al mesero y dejarle un mensaje; invitar a un amigo; ver el platillo en 3D; foto de la gente y del mesero; ventas del día; «Mías / Todas» y mesas asignadas; el perfil del mesero.

«¿Quién invita?» sí existe a su modo: «Yo pago la de Ana».

Tampoco entra cambiar un platillo que ya salió a la cocina. El prototipo lo pide desde el teléfono («Modificar orden»); en Carta lo cambia el mesero, y la hoja de la campana lo dice.

## Lo que el prototipo enseña y Carta no sabe

| En el prototipo | Por qué no | Qué va en su lugar |
|---|---|---|
| «Tiempo estimado · 12–15 min» | Nadie se lo dice a Carta. Y decidiste que quien come no ve relojes (B1, 22 de diciembre) | El paso en que va, con un brillo que no avanza ni promete |
| La barra de la comida que se llena | La cocina no avisa cuánto lleva | El mismo brillo. La barra que sí avanza cuenta personas listas |
| «¡Carlos va en camino!» | Las mesas no tienen un mesero asignado | «Tu mesero ya tiene la orden» |
| Deshacer una llamada | Al tocar, a Marisol ya le sonó | Se pregunta antes, en la hoja |

## Preguntas abiertas

- **[ACLARAR-1] ¿Qué hace un segundo toque en el «+»?**
  Escenario: Ana agrega una limonada y quiere otra para Beto.
  - **A (recomendada). Agrega otra.** El «+» se queda en su sitio y a su izquierda aparecen «−» y el número. Dos toques sin querer se ven como un 2.
  - **B. La quita,** como en el prototipo: el «+» se vuelve palomita y otro toque la borra. Para dos limonadas hay que abrirla. Un doble toque sin querer la agrega y la quita, y Ana cree que la pidió.
  - **C. Agrega otra, y sólo se quita en «Mi mesa».** El renglón queda más limpio: una palomita con el número. Corregir un error cuesta ir a otra página.

- **[ACLARAR-2] ¿Dónde cierra su cuenta quien se va antes de que llegue la comida, o sólo pidió una cerveza?**
  Dijiste: «"cerrar mi cuenta" igual creo lo dejaría fuera o quitaría». Hoy se puede cerrar en cualquier momento.
  Escenario: Beto se toma su cerveza y se va. Marisol todavía no ha tocado «Servida».
  - **A (recomendada). En la hoja de la campana,** como último renglón. Sale de la pantalla, como querías, y nadie se queda atorado.
  - **B. No se puede hasta que todo esté servido.** Quien tenga prisa llama al mesero, que puede cerrarla por él. Depende de que alguien toque «Servida», y a los dos meseros simulados les costó saber cuándo (B60).
  - **C. Como texto al final de «Mi mesa»,** siempre. Se encuentra mejor, y vuelve a estar en la pantalla de la que lo querías quitar.

- **[ACLARAR-3] ¿La cantidad y la nota de cada platillo se ven siempre?**
  Pediste que cada platillo se vea como en el prototipo. Ahí no hay cantidad ni nota. En Carta la nota importa: a veces es una alergia.
  Escenario: Ana lleva tres platillos y quiere el mole sin ajonjolí.
  - **A (recomendada). Al tocar «Cantidad y nota».** El renglón queda como el del prototipo, y ahí mismo se abre lo demás. Una nota ya escrita se lee siempre.
  - **B. Siempre abiertas,** como hoy, con la foto. Nadie tiene que descubrir la nota, y tres platillos ocupan más de una pantalla.

- **[ACLARAR-4] Si alguien llama al mesero sin haber confirmado, ¿se va el botón «Confirmar»?**
  Dijiste: «que el botón de "confirmar mi orden" desaparezca una vez se llame al mesero (sustituido por el aviso opaco)». En el prototipo eso pasa cuando todos confirmaron; en Carta también se puede llamar antes.
  Escenario: Ana llama para preguntar qué lleva el mole. Marisol le contesta y Ana quiere confirmar.
  - **A (recomendada). No se va.** El aviso «Mesero avisado» sale arriba y «Confirmar» sigue abajo. El botón se va cuando la orden sale.
  - **B. Se va durante los 3 minutos,** al pie de la letra. Ana no puede pedir en ese rato, y como la llamada es de toda la mesa, Beto y Carla tampoco.

- **[ACLARAR-5] ¿Qué quieres en la app del mesero?** Puedes elegir varias. Lo que ya tiene: qué mesa llama, arriba y en todas las pantallas; «Atender»; la fase de cada mesa con su reloj; cuántas personas hay; quién falta por confirmar; las cuentas y su total.

  | Le falta, frente al prototipo | Tamaño | ¿Toca el servidor? |
  |---|---|---|
  | **a. Pestaña «Pedidos»:** todos los pedidos juntos, el que lleva más tiempo primero, con «Atender» y «Servida» ahí mismo (recomendada) | Mediano | No |
  | **b. «5 de 12 ocupadas»** junto al título de las mesas (recomendada) | Chico | No |
  | **c. Minutos desde que se sentaron,** en cada mesa: «4 personas · 32 min» (recomendada) | Chico | No |
  | d. El total de la mesa en su tarjeta | Mediano | Sí |
  | e. El encabezado de la mesa en vino, con la gente | Chico | No |
  | f. Marcar servido platillo por platillo | Grande: pide su propia spec | Sí |
  | g. Que el mesero agregue platillos o cambie cantidades | Grande: pide su propia spec | Sí |

  La **a** es la que más se nota: hoy hay que entrar mesa por mesa. No propongo «3 de 4 pagaron», que quitaste en B1. Cómo les fue a los dos meseros simulados con la app de hoy: [la capitana en su primer día](../../research/2026-12-29-visitante-capitana-primer-dia.md) y [el mesero distraído](../../research/2026-12-28-visitante-mesero-distraido.md).

## Lecturas que apruebas al fusionar

Son cosas que decidí para que todo cuadre. Cambia la que quieras.

1. **Una campana, no una llamada directa.** En el prototipo la campana llama con un toque y deja deshacer. Aquí sube la hoja primero. Son los mismos dos toques de hoy (abrir «Mi orden» y llamar), y ahora desde cualquier página.
2. **La hoja dice «¿Qué necesitas?»** y no «¿Qué deseas hacer?». Suena más a la mesa. Si prefieres la del prototipo, es cambiar una línea.
3. **El aviso al mesero dura hasta que alguien toca «Atender».** Entonces la página pasa sola a «En la cocina».
4. **La fila de la gente pierde las palomitas cuando sale la orden,** porque ya empieza otra cuenta. Es lo decidido en B59.
5. **La bolita de «Ver mi orden» flota arriba a la derecha.** Abajo taparía lo que se lee de los alérgenos.
6. **«Top 3 del chef» no lleva «+».** Esas tarjetas no dicen qué contienen. El mismo platillo está más abajo, con su «+» y sus alérgenos.
7. **Con la orden confirmada no hay «+».** Primero se toca «Cambiar orden». Hoy el botón está y contesta que ya no se puede.
8. **«Agregar a mi orden · $385.00» se acorta a «Agregar · $385.00».** Si no, no cabe junto a la cantidad.
9. **«Mi orden» y no «Tu orden».** El prototipo dice «Tu orden»; tú escribiste «Mi mesa → Mi orden».
10. **«Orden 1» y «Orden 2» en vez de «Ronda 1».** «Ronda» suena a bebidas.
11. **«¡Buen provecho!» sale cuando el mesero valida el pago,** no cuando la persona dice que pagó.
12. **La foto es la misma del menú:** la del restaurante, o su dibujo si no hay foto. Los círculos de la gente siguen con su inicial y su color.
13. **M2 deja de servir como meta en el piloto.** Mide cuántas mesas abren tres platillos o más, con meta de 50 % ([01 §1](../../plan/01_Alcance_v1.md)). Con el «+» se pide sin abrir ninguno, así que va a bajar aunque todo vaya mejor. Propongo seguir viéndola sin meta y juzgar con M3, cuántas mesas confirman una orden. No se guarda nada nuevo de quien come.
14. **Desde la segunda orden, «Esperando a…» nombra sólo a quien la detiene:** quien ya agregó algo y no ha confirmado. Es la regla de hoy (AC-29.2). El contador sigue contando a toda la mesa.
15. **Un platillo con nota no se quita con «−» desde el menú.** Ahí no se ve la nota y se perdería. Se quita en «Mi mesa».
16. **Las fotos de la maqueta son dibujos** de la película de los planos, y sus datos son inventados.

## Datos por conseguir

| Dato | Para qué | Cómo |
|---|---|---|
| Si la gente encuentra el «+» y la campana sin que le digan | Confirmar [ACLARAR-1] y la lectura 1 | Los comensales simulados de T-4.68, antes de fusionar (gasta de tu plan: con tu sí). Después, preguntar en el piloto |
| Cuántas veces se agrega de más por un doble toque | Saber si A es la buena | Que Marisol lo pregunte la primera semana. Carta no lo guarda |
| Si 600 ms basta para no tocar lo que se acaba de mover | AC-50.26 | Teléfonos simulados y el piloto; es el mismo dato pendiente de la app del mesero |

## Qué criterios de hoy cambian

**Se enmiendan** cuando apruebes esta spec, cada uno en el PR de su tarea:

| Criterio | Hoy dice | Pasa a decir |
|---|---|---|
| AC-10.1 | Se agrega con cantidad y nota | También desde el menú, con cantidad 1 y sin nota; la nota se escribe en «Mi mesa» |
| AC-29.19 | Se abre la pantalla de su cuenta | Lo mismo, como página |
| AC-42.5 | «CUANDO … toque "Agregar a alguien"» | El botón es un círculo; su nombre para quien usa lector de pantalla sigue siendo ése |
| AC-47.3 | El aviso sale en la tarjeta y al abrirlo | Se añade: y no se puede agregar con un toque desde el menú |
| M2 (01 §1) | Meta de 50 % | Se observa, sin meta (lectura 13) |

**Siguen igual y sólo cambian de lugar:** AC-04.4, AC-09.1, AC-09.2, AC-10.2 a AC-10.6, AC-11.1 a AC-11.6, AC-12.3, AC-12.6, AC-12.7, AC-29.2 a AC-29.4, AC-29.6 a AC-29.8, AC-29.11, AC-29.16, AC-29.17, AC-31.13 a AC-31.17, AC-34.4, AC-37.1 a AC-37.11, AC-42.1, AC-42.15 a AC-42.17, AC-42.22, AC-42.27, AC-47.1, AC-47.13, AC-48.8 y AC-49.12.

No encontré ningún criterio que diga cuándo se puede cerrar una cuenta. AC-29.3 dice qué pasa al cerrarla, y el servidor la deja cerrar siempre. AC-50.20 lo escribe por primera vez.

## Impacto en el plan

Sin migración, sin cambio en la API y sin ADR nuevo. Lo revisé campo por campo: la foto sale del menú que el teléfono ya tiene, por el id del platillo, que ya viene en la orden y en la cuenta; los tres pasos son los tres estados que ya tiene cada comanda. Lo único que tocaría el servidor es la opción **d** de [ACLARAR-5].

La carta pesa hoy 144.0 KB de los 250 permitidos (medido con `presupuesto.mjs` el 30 de diciembre).

| Tarea | Qué | Tamaño | Sólo toca | Criterios |
|---|---|---|---|---|
| **T-4.147** | «Mi mesa» como página, con lo de hoy adentro: dirección, regreso, avisos que no tapan, el círculo para agregar a alguien | Grande | `comensal/SesionMesa.tsx`, `comensal/mesa/` (nueva), `orden/HojaOrden.tsx` (se parte en piezas), `entrada/Bienvenida.tsx`, `llave/AvisosDeLaMesa.tsx`, `frontend/scripts/comun.mjs` y los guiones que abren «Mi orden» | 50.8, .13, .24, .25 |
| **T-4.148** | La gente, el platillo con foto y el pie que confirma o espera | Mediana | `comensal/orden/`, menos las barras y lo de llamar | 50.9, .10, .11, .26 |
| **T-4.149** | El «+» y la barra | Mediana | `comensal/menu/`, `orden/BarraOrden.tsx`, `cuenta/BarraCuenta.tsx`, `llave/BarraUnirme.tsx` | 50.1 a .5, .7 |
| **T-4.150** | Al abrir el platillo | Chica | `comensal/platillo/` | 50.6 |
| **T-4.151** | La campana y su hoja | Chica | `comensal/llamar/` (nueva), con lo que hoy es «Llamar al mesero» | 50.14, .15 |
| **T-4.152** | El aviso, la cocina y la comida entregada | Mediana | `comensal/mesa/ComoVa.tsx` y sus piezas | 50.12, .16 a .20 |
| **T-4.153** | La cuenta | Grande | `comensal/cuenta/`, menos la barra | 50.21 a .23 |
| **T-4.154** | La app del mesero: lo que elijas | Según lo que elijas | `frontend/src/personal/` | Los de [ACLARAR-5] |
| **T-4.155** | La vuelta completa: la noche simulada, los teléfonos simulados, la letra al doble y las capturas | Mediana | `pruebas/`, `frontend/scripts/` | 50.27 y todos otra vez |

**En qué orden**

1. **T-4.147, sola en su carril.** Es la única que toca `SesionMesa.tsx`; deja hechos los huecos donde las demás ponen lo suyo. A la vez pueden ir **T-4.150** y **T-4.154**, que no comparten nada con ella.
2. **T-4.148, T-4.149, T-4.151, T-4.152 y T-4.153, a la vez.** Cada una en su carpeta.
3. **T-4.155,** cuando estén unidas.

**De dónde parte.** T-4.147 sale de la rama que ya tenga dentro T-4.142, T-4.145 y T-4.146. Tocan los mismos archivos:

| Tarea | Archivos | Con cuál choca |
|---|---|---|
| **T-4.142** | `comensal/orden/` (`HojaOrden`, `useOrden`, `textos`, `espera`, `clavesDeAgregar`), `entrada/PantallaOtraMesa.tsx` y `personal/` (`Mesas`, `Agotado`, `DetalleMesa`, `textos`) | T-4.147, T-4.148, T-4.149, T-4.151 y T-4.154 |
| **T-4.145** | `comensal/SesionMesa.tsx`, `comensal/Area.tsx`, `entrada/` (`Bienvenida`, `useEntrada`), `menu/useControladorMenu.ts` y `orden/useOrden.ts` | T-4.147 y T-4.149 |
| **T-4.146** | Todavía sin código. Vale para todo lo que cambia algo: agregar, quitar, confirmar, la cuenta y llamar | T-4.148, T-4.149, T-4.151 y T-4.153 |

**Para quien las construya**

- **Si la mesa cambia con «Mi mesa» abierta, la página se cierra o se monta otra vez.** Nada de la mesa de antes (gente, orden, cuenta, hoja de la campana) se queda a la vista (T-4.145).
- **`SesionMesa.tsx` es donde chocarían.** Si una tarea de la segunda ola necesita tocarlo, el hueco de T-4.147 quedó mal: se arregla ahí.
- **Diecinueve guiones tocan «Mi orden» o «Confirmar mi orden» por su nombre:** diez en `frontend/scripts/`, cinco en `pruebas/telefonos/`, tres en `pruebas/visitantes/` y uno en `pruebas/carga/`. T-4.147 pone esos pasos (abrir «Mi mesa», confirmar, llamar, cerrar la cuenta) una sola vez en `comun.mjs`; las demás cambian ese paso, no cada guion.
- **Cada toque en «+» lleva su propia clave** y pasa por la cola de `useOrden`, como el botón de hoy. Sólo repite su clave el toque que terminó sin saberse si quedó (T-4.140): sin eso, un corte de red agrega dos moles.
- **Una página no es una hoja.** `HojaInferior` hoy sube el campo cuando sale el teclado (T-4.104) y detiene el menú de atrás (T-4.107). «Mi mesa» no la usa: lo del teclado hay que dárselo a la página, y se prueba en los teléfonos simulados, no sólo en vitest.
- **«Mi mesa» va encima del menú,** como hoy el platillo, sin desmontarlo. Si no, se pierde el lugar del menú (T-2.6).
- **La regla del doble toque** vale para todo lo que cambia de sitio solo: «Confirmar» por «Cambiar orden», y el aviso por la cocina.
- **A quién se espera lo calcula el teléfono** con lo que ya recibe de cada persona (su estado y sus platillos). En la segunda orden no es «todas las que faltan»: es quien tiene algo sin confirmar.
- **La dirección `/m/mesa` ya existe** (quien entra con el QR del mesero). La página nueva no puede llamarse igual.
- **Entran juntas a `master`,** salvo T-4.150 y T-4.154: con la mitad, quien come vería dos formas de pedir.
