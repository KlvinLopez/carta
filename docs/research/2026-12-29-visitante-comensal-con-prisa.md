# Visitante sin guion: el comensal con prisa (T-4.68)

> Lo genera `pruebas/visitantes/informe.mjs` con `2026-12-29-visitante-comensal-con-prisa/corrida.json` (la corrida) y `2026-12-29-visitante-comensal-con-prisa/juicio.json` (lo que juzga quien la revisó). Son **sospechas**, no fallos: cada una se repite a mano antes de anotarla.

## En corto

- **Qué quería (sus palabras):** Pedir algo, comer, pagar e irme en veinte minutos.
- **Si lo logró (según él):** Sí. Pedí el guacamole, llegó, cerré la cuenta con 10 % de propina ($159.50) y Chema validó el pago. Me frenó al principio que pidieran un código que no tenía, hasta que oí al mesero decirlo. Después de agregar el platillo no quedaba claro qué había pasado. No entendí «0 de 1 listos» y al cerrar la cuenta no decía cómo pagar.
- **Lo que quedó en la base (no es su palabra):** comensales que entraron, 1; comandas: servida; llamadas: ninguna; pagos validados, 1; mesa **sin liberar**.
- **Acciones:** 24 de 60; dudas que anotó: 3; duró 2 min 58 s.
- **Consumo del visitante:** 0.10 USD (estimación del CLI, no una factura).

## Qué se le dijo

> Entraste solo a un restaurante, te sentaste en la mesa 5 y leíste con tu teléfono el código de la mesa: la pantalla es la que se abrió.
> Traes prisa: tienes veinte minutos y no lees lo que no hace falta.
> Quieres pedir algo, comer, pagar e irte.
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

**Dónde:** acción 13, pantalla hoja «Mi orden».

**Vio y anotó (sus palabras):**

> Ya confirmé y arriba dice «0 de 1 listos»: no sé si es que mi platillo no está listo o si falta que alguien confirme. «C1» tampoco me dice nada.

**Supongo:** El contador cuenta órdenes confirmadas que todavía no salen: al salir la ronda vuelve a 0, y con una sola persona nunca pasa de 0. Se lee «lo tuyo no está listo». Calvin ya lo vio en la primera mesa real (15 de diciembre) y en B1 dejó el contador sólo mientras piden; se corrigió en la app del personal, no en el teléfono de quien come.

**Para repetirlo:** Con una y con dos personas, mirar «Mi orden» en cada fase. Repetido el 29 de diciembre sin modelo con `pruebas/visitantes/repetir-cuatro.mjs`. Sale igual: «0 de 1» y «0 de 2» con la ronda enviada, en preparación y servida.

<img src="2026-12-29-visitante-comensal-con-prisa/15-duda-02.jpg" alt="«0 de 1 listos» sigue ahí con el pedido ya enviado, y también servido" width="260">

### 2. Al cerrar la cuenta no dice cómo se paga · gravedad media

**Dónde:** acción 20, pantalla hoja «Mi cuenta».

**Vio y anotó (sus palabras):**

> Cerré la cuenta y no sé cómo pagar: no dice si viene el mesero, si pago en caja o aquí. Solo veo «Llamar al mesero» y «Ya pagué», y todavía no he pagado.

**Supongo:** AC-37.10 pide una vista «para enseñar al mesero», y así se llama para el lector de pantalla, pero a la vista sólo dice «Cerraste tu cuenta.». Quien no lo sabe duda entre esperar, ir a la caja o tocar «Ya pagué» sin haber pagado. Los dos comensales lo anotaron por separado y los dos llamaron al mesero.

**Para repetirlo:** Cerrar la cuenta y leer lo que queda a la vista. Repetido el 29 de diciembre sin modelo con `pruebas/visitantes/repetir-cuatro.mjs`. Sale igual: ningún texto dice quién cobra ni cómo.

<img src="2026-12-29-visitante-comensal-con-prisa/23-duda-03.jpg" alt="Al cerrar la cuenta no dice cómo se paga" width="260">

### 3. Agregó el platillo y no vio qué había pasado · gravedad baja

**Dónde:** acción 5, pantalla el platillo.

**Vio (del registro):** Al terminar dijo que «después de agregar el platillo no quedaba claro qué había pasado».

**Supongo:** Descartada en su mayor parte: Carta dice «Agregado a tu orden» unos dos segundos y la herramienta no se lo enseñó. Lo que sí es de Carta: al irse el aviso queda un hueco, y nada a la vista dice que ya hay algo en la orden.

**Para repetirlo:** Agregar un platillo y mirar el pie hasta que se vaya el aviso. Repetido el 29 de diciembre sin modelo con `pruebas/visitantes/repetir-cuatro.mjs`.

<img src="2026-12-29-visitante-comensal-con-prisa/06-paso-05.jpg" alt="Agregó el platillo y no vio qué había pasado" width="260">

### 4. Sin las seis cifras no puede llamar a nadie desde el teléfono · gravedad baja

**Dónde:** acción 2, pantalla hoja «Unirme a la mesa».

**Vio y anotó (sus palabras):**

> Vengo solo y para unirme me piden seis cifras de la pantalla del mesero o de alguien de la mesa. No tengo código, no hay mesero a la vista ni un botón aquí para llamarlo.

**Supongo:** No es un fallo: es la decisión A14, nada que llegue de fuera de la mesa llega a una persona. La hoja ya dice a quién pedírselo.

**Para repetirlo:** No hace falta.

<img src="2026-12-29-visitante-comensal-con-prisa/03-duda-01.jpg" alt="Sin las seis cifras no puede llamar a nadie desde el teléfono" width="260">

## Otras cosas del registro

- Armó su pedido antes de tener el número y no lo perdió: al entrar a la mesa subió con él.

## Cómo terminó

<img src="2026-12-29-visitante-comensal-con-prisa/28-final.jpg" alt="pantalla final" width="260">

## Consumo

| Dato | Valor |
|---|---|
| Modelo y esfuerzo | `claude-sonnet-5-6`, medium |
| Tokens de entrada | 42 |
| Tokens de salida | 2,612 |
| Tokens de caché leídos | 147,594 |
| Tokens de caché escritos | 14,547 |
| Costo estimado por el CLI | 0.10 USD |
| Primera petición | 1,807 tokens |
| Peticiones revisadas / sin revisar / con algo de fuera | 20 / 0 / 0 |
| Tiempo del visitante / con montar y desmontar | 2 min 58 s / 3 min 8 s |
| Peso de las capturas guardadas aquí | 92 KB (5) |

## Lo que costarían los otros cuatro (supuesto)

No se han corrido. **Supongo** que cada uno cuesta como éste (0.10 USD) y que, en el peor caso, llega al tope de 60 acciones a 0.0041 USD por acción (0.25 USD). Los cuatro juntos: **unos 0.40 USD, y hasta 0.99 USD si todos llegan al tope**. La cuenta se queda corta si la caché rinde menos, porque cada acción carga las pantallas anteriores y las corridas largas pesan más por acción. **Dato por conseguir:** correrlos (una vez cada uno).

## Límites de esta corrida

- Una corrida de un personaje: lo que no tropezó no está descartado.
- La gente de la mesa es guion, sin modelo: sus tiempos y frases son los que se les escribieron, y van más rápido que una cena.
- Es Chromium en la nube con ancho de teléfono, no un teléfono.
- La herramienta no enseña lo que dura poco: espera a que acaben las animaciones antes de la captura. Un aviso de dos segundos nunca lo ve el visitante.
