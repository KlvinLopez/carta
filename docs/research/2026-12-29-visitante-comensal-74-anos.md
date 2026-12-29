# Visitante sin guion: una persona de 74 años con la letra grande (T-4.68)

> Lo genera `pruebas/visitantes/informe.mjs` con `2026-12-29-visitante-comensal-74-anos/corrida.json` (la corrida) y `2026-12-29-visitante-comensal-74-anos/juicio.json` (lo que juzga quien la revisó). Son **sospechas**, no fallos: cada una se repite a mano antes de anotarla.

## En corto

- **Qué quería (sus palabras):** Ver la carta, pedir una comida que no picara, comer y pagar mi cuenta.
- **Si lo logró (según él):** Sí. Pedí la costilla braseada con la nota «Sin picante», me la sirvieron, cerré la cuenta con 10 % de propina ($462) y me validaron el pago. Me costó saber qué pica, porque no lo dice. Para pedir tuve que meter el número que me dio el mesero. No entendí «0 de 1 listos» ni «C1», y al cerrar la cuenta no decía cómo pagar.
- **Lo que quedó en la base (no es su palabra):** comensales que entraron, 1; comandas: servida; llamadas: no se leyó; pagos validados, 1; mesa: no se leyó.
- **Revisado después por quien leyó la corrida:** el 29 de diciembre, en la base de esa corrida: 1 llamada atendida y la mesa liberada.
- **Acciones:** 32 de 60; dudas que anotó: 4; duró 3 min 15 s.
- **Consumo del visitante:** 0.13 USD (estimación del CLI, no una factura).

## Qué se le dijo

> Tienes setenta y cuatro años. Entraste a un restaurante, te sentaste en la mesa 5 y con la cámara leíste el código de la mesa: la pantalla es la que se abrió. Tu teléfono tiene la letra grande.
> Lees despacio, desconfías de tocar donde no entiendes y prefieres que te digan las cosas claras.
> Quieres ver qué hay, pedir una comida que no sea picante, comer y pagar tu cuenta.
> 
> Tienes un teléfono en la mano. Sólo puedes mirar la pantalla, tocar un punto, escribir, deslizar, volver atrás, esperar unos segundos. No sabes de la aplicación más que lo que ves en la pantalla y lo que oigas.
> Actúa como esa persona, no como alguien que prueba programas: haz lo que de verdad harías.
> Si algo te hace dudar (no sabes dónde tocar, no entiendes algo, no pasa lo que esperabas o no encuentras lo que buscas), anótalo con `dudar` en ese momento, con la pantalla delante, y sigue. No anotes dudas que no tuviste.
> Cuando termines lo que querías hacer, o te rindas, usa `terminar` y di qué querías y si lo lograste.
> Tienes como mucho 60 acciones. Habla poco: haz.
> 
> Acabas de sentarte.

## Sospechas, de la más grave a la menos

La gravedad es juicio mío. «Vio» sale del registro; «Supongo» es mi lectura y puede estar mal.

### 1. «0 de 1 listos» sigue ahí con el pedido ya enviado, y también servido · gravedad media

**Dónde:** acción 23, pantalla hoja «Mi orden».

**Vio y anotó (sus palabras):**

> Ya me sirvieron, pero arriba sigue diciendo «0 de 1 listos».

**Supongo:** El contador cuenta órdenes confirmadas que todavía no salen: al salir la ronda vuelve a 0, y con una sola persona nunca pasa de 0. Se lee «lo tuyo no está listo». Calvin ya lo vio en la primera mesa real (15 de diciembre) y en B1 dejó el contador sólo mientras piden; se corrigió en la app del personal, no en el teléfono de quien come.

**Para repetirlo:** Con una y con dos personas, mirar «Mi orden» en cada fase. Repetido el 29 de diciembre sin modelo con `pruebas/visitantes/repetir-cuatro.mjs`. Sale igual: «0 de 1» y «0 de 2» con la ronda enviada, en preparación y servida.

<img src="2026-12-29-visitante-comensal-74-anos/26-duda-03.jpg" alt="«0 de 1 listos» sigue ahí con el pedido ya enviado, y también servido" width="260">

### 2. Después de confirmar, «Mi orden» ya no dice qué pidió ni cuánto es · gravedad media

**Dónde:** acción 19, pantalla hoja «Mi orden».

**Vio y anotó (sus palabras):**

> Arriba dice «0 de 1 listos» y un círculo con «C1»; no entiendo qué es. Además ya no veo lo que pedí ni el precio, sólo «Ronda 1: Enviada al mesero».

**Supongo:** Lo pedido sólo se vuelve a ver en «Cerrar mi cuenta», y nadie va ahí para revisar su pedido. El prototipo tampoco lo enseña en esa pantalla, sólo los pasos («Orden enviada», «En cocina», «Servida»): es una idea nueva, y la decide Calvin.

**Para repetirlo:** Mirar «Mi orden» en cada fase y tocar el círculo propio. Repetido el 29 de diciembre sin modelo con `pruebas/visitantes/repetir-cuatro.mjs`. Sale igual con una y con dos personas; tocar el círculo tampoco lo enseña.

<img src="2026-12-29-visitante-comensal-74-anos/21-duda-02.jpg" alt="Después de confirmar, «Mi orden» ya no dice qué pidió ni cuánto es" width="260">

### 3. Al cerrar la cuenta no dice cómo se paga · gravedad media

**Dónde:** acción 28, pantalla hoja «Mi cuenta».

**Vio y anotó (sus palabras):**

> Dice «Cerraste tu cuenta» pero no dice cómo ni dónde pago: ¿viene el mesero solo?, ¿voy a la caja? Voy a llamar al mesero.

**Supongo:** AC-37.10 pide una vista «para enseñar al mesero», y así se llama para el lector de pantalla, pero a la vista sólo dice «Cerraste tu cuenta.». Quien no lo sabe duda entre esperar, ir a la caja o tocar «Ya pagué» sin haber pagado. Los dos comensales lo anotaron por separado y los dos llamaron al mesero.

**Para repetirlo:** Cerrar la cuenta y leer lo que queda a la vista. Repetido el 29 de diciembre sin modelo con `pruebas/visitantes/repetir-cuatro.mjs`. Sale igual: ningún texto dice quién cobra ni cómo.

<img src="2026-12-29-visitante-comensal-74-anos/32-duda-04.jpg" alt="Al cerrar la cuenta no dice cómo se paga" width="260">

### 4. Con la letra grande, parte del texto se queda chico · gravedad media

**Dónde:** acción 24, pantalla hoja «Cerrar mi cuenta».

**Vio (del registro):** No lo anotó. En sus capturas, el nombre del platillo, el precio y «Consumo» van más chicos que lo que tienen al lado.

**Supongo:** `base.css` fija la letra del cuerpo en 16 px y todo lo que la hereda no crece; lo demás sí. Falta medirlo en un teléfono de verdad: aquí se agranda la letra del navegador.

**Para repetirlo:** Las mismas hojas con la letra al 100 % y al 150 %. Repetido el 29 de diciembre sin modelo con `pruebas/visitantes/repetir-cuatro.mjs`. En «Cerrar mi cuenta» y en «Mi cuenta», algo más de un tercio de los textos no crece.

<img src="2026-12-29-visitante-comensal-74-anos/27-paso-24.jpg" alt="Con la letra grande, parte del texto se queda chico" width="260">

### 5. La carta no dice qué pica · gravedad baja

**Dónde:** acción 7, pantalla el platillo.

**Vio y anotó (sus palabras):**

> No dice en ningún lado si el platillo pica o no. Supongo que la costilla con tamarindo no pica, pero no estoy seguro.

**Supongo:** No es un fallo: Carta enseña «Picante» si el restaurante lo marca, y en la carta de prueba ningún platillo lo trae. Lo que falta es que el dueño sepa que puede marcarlo.

**Para repetirlo:** Contar en la base cuántos platillos lo traen: ninguno.

<img src="2026-12-29-visitante-comensal-74-anos/08-duda-01.jpg" alt="La carta no dice qué pica" width="260">

## Repetido a mano, sin modelo

Lo mide `pruebas/visitantes/repetir-cuatro.mjs` (teléfono de 390 × 844, Chromium, contra una copia local) sobre el código de `cc09354`, el 2026-12-29. Son guiones: repiten lo que se ve, no lo que una persona entiende.

**Lo que enseña «Mi orden» en cada fase:**

| En la mesa | Fase | Contador | ¿Lo que pidió? | ¿El precio? | Ronda |
|---|---|---|---|---|---|
| 1 | armando | 0 de 1 listos | sí | sí | — |
| 1 | ronda enviada | 0 de 1 listos | no | no | Enviada al mesero |
| 1 | ronda enviada, tocando el círculo propio | 0 de 1 listos | no | no | Enviada al mesero |
| 1 | en preparación | 0 de 1 listos | no | no | En preparación |
| 1 | servida | 0 de 1 listos | no | no | Servida |
| 2 | armando | 0 de 2 listos | sí | sí | — |
| 2 | confirmó, falta la otra persona | 1 de 2 listos | sí | sí | — |
| 2 | ronda enviada | 0 de 2 listos | no | no | Enviada al mesero |
| 2 | ronda enviada, tocando el círculo propio | 0 de 2 listos | no | no | Enviada al mesero |
| 2 | en preparación | 0 de 2 listos | no | no | En preparación |
| 2 | servida | 0 de 2 listos | no | no | Servida |

**La cuenta recién cerrada, a la vista:** «Mi cuenta» · «×» · «Cerraste tu cuenta.» · «Consumo» · «$145.00» · «Propina» · «$14.50» · «Total» · «$159.50» · «Llamar al mesero» · «1» · «×» · «Guacamole de la casa» · «$145.00» · «Cambiar mi propina» · «Puedes cambiarla hasta que tu mesero valide el pago.» · «10» · «%» · «15» · «%» · «20» · «%» · «Sin propina» · «Otra» · «Propina:» · «$14.50» · «Ya pagué».

**¿Algún texto dice cómo o con quién se paga?** no (las palabras que se buscan están en el guion).

**Con la letra del teléfono al 150 %, lo que no crece:**

| Hoja | Textos comparados | No crecen | Cuáles |
|---|---|---|---|
| Cerrar mi cuenta | 19 | 7 | «×» · «1» · «Guacamole de la casa» · «Propina:» · «sin elegir» · «Consumo» · «Propina» |
| Mi cuenta, cerrada | 21 | 8 | «×» · «Consumo» · «$145.00» · «Propina» · «$14.50» · «1» · «Guacamole de la casa» · «Propina:» |

**Picante en la carta de prueba:** de 22 platillos, 0 con nivel y 0 con la etiqueta.

## Otras cosas del registro

- Entrar a la mesa le tomó cuatro acciones, y la nota para la cocina la encontró sin ayuda.
- La propina y el total los entendió a la primera.

## Cómo terminó

<img src="2026-12-29-visitante-comensal-74-anos/37-final.jpg" alt="pantalla final" width="260">

## Consumo

| Dato | Valor |
|---|---|
| Modelo y esfuerzo | `claude-sonnet-5-6`, medium |
| Tokens de entrada | 52 |
| Tokens de salida | 3,370 |
| Tokens de caché leídos | 241,615 |
| Tokens de caché escritos | 18,965 |
| Costo estimado por el CLI | 0.13 USD |
| Primera petición | 1,859 tokens |
| Peticiones revisadas / sin revisar / con algo de fuera | 25 / 0 / 0 |
| Tiempo del visitante / con montar y desmontar | 3 min 15 s / 3 min 25 s |
| Peso de las capturas guardadas aquí | 141 KB (6) |

## Límites de esta corrida

- Una corrida de un personaje: lo que no tropezó no está descartado.
- La gente de la mesa es guion, sin modelo: sus tiempos y frases son los que se les escribieron, y van más rápido que una cena.
- Es Chromium en la nube con ancho de teléfono, no un teléfono.
- La herramienta no enseña lo que dura poco: espera a que acaben las animaciones antes de la captura. Un aviso de dos segundos nunca lo ve el visitante.
