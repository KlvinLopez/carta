# Visitante sin guion: la dueña que sabe poco de tecnología (T-4.68)

> Lo genera `pruebas/visitantes/informe.mjs` con `2026-12-29-visitante-duena-sin-tecnologia/corrida.json` (la corrida) y `2026-12-29-visitante-duena-sin-tecnologia/juicio.json` (lo que juzga quien la revisó). Son **sospechas**, no fallos: cada una se repite a mano antes de anotarla.

## En corto

- **Qué quería (sus palabras):** Subirle diez pesos a un platillo, marcar otro como agotado y ver qué está pidiendo la gente que está cenando.
- **Si lo logró (según él):** Sí. Subí el Guacamole de la casa de $145 a $155, puse las Tostadas de atún como agotadas y vi la mesa 3: un Agua del día y unos Churros, en cocina. Me salió fácil. Sólo me confundió lo de «2 comensales» junto a «Entraron 1 de 4» y «0 min sin acciones».
- **Lo que quedó en la base (no es su palabra):** comensales que entraron, 2; comandas: atendida; llamadas: no se leyó; pagos validados, 0; mesa: no se leyó.
- **Lo que cambió en el menú:** no se leyó.
- **Revisado después por quien leyó la corrida:** el 29 de diciembre, en la base de esa corrida: el guacamole de la casa quedó en $155.00 (estaba en $145.00) y las tostadas de atún, agotadas; en la mesa 3 no hubo llamadas y seguía abierta.
- **Acciones:** 13 de 60; dudas que anotó: 1; duró 0 min 21 s.
- **Consumo del visitante:** 0.06 USD (estimación del CLI, no una factura).

## Qué se le dijo

> Eres la dueña de un restaurante, La Ceiba. Traes en la mano tu teléfono con la página para dueños abierta. Tu correo es duena@ejemplo.com, el de la cuenta de Google de este teléfono.
> Sabes mucho de tu negocio y poco de tecnología.
> Quieres subirle diez pesos a un platillo, marcar otro como agotado porque se acabó y ver qué está pidiendo la gente que está cenando.
> 
> Tienes un teléfono en la mano. Sólo puedes mirar la pantalla, tocar un punto, escribir, deslizar, volver atrás, esperar unos segundos. No sabes de la aplicación más que lo que ves en la pantalla y lo que oigas.
> Actúa como esa persona, no como alguien que prueba programas: haz lo que de verdad harías.
> Si algo te hace dudar (no sabes dónde tocar, no entiendes algo, no pasa lo que esperabas o no encuentras lo que buscas), anótalo con `dudar` en ese momento, con la pantalla delante, y sigue. No anotes dudas que no tuviste.
> Cuando termines lo que querías hacer, o te rindas, usa `terminar` y di qué querías y si lo lograste.
> Tienes como mucho 60 acciones. Habla poco: haz.
> 
> Es la hora de la cena y hay gente en tu restaurante.

## Sospechas, de la más grave a la menos

La gravedad es juicio mío. «Vio» sale del registro; «Supongo» es mi lectura y puede estar mal.

### 1. La mesa dice «2 comensales» y también «Entraron 1 de 4» · gravedad media

**Dónde:** acción 11, pantalla lista de mesas de «Pedidos».

**Vio y anotó (sus palabras):**

> En la mesa 3 dice «2 comensales» y abajo «Entraron 1 de 4». No entiendo cuántas personas hay sentadas. Tampoco sé qué es «0 min sin acciones».

**Supongo:** «Entraron 1 de 4» cuenta sólo la última llave que se dio, y dura los 3 minutos que ella vive. Con una llave por persona no cuadra con los comensales. Con la misma llave para los dos dice «2 de 4», que suena a que faltan otros dos.

**Para repetirlo:** Dos personas con la misma llave y dos con una llave cada una. Repetido el 29 de diciembre sin modelo con `pruebas/visitantes/repetir-cuatro.mjs`. Sale «Entraron 2 de 4» y «Entraron 1 de 4», las dos junto a «2 comensales».

<img src="2026-12-29-visitante-duena-sin-tecnologia/12-duda-01.jpg" alt="La mesa dice «2 comensales» y también «Entraron 1 de 4»" width="260">

## Repetido a mano, sin modelo

Lo mide `pruebas/visitantes/repetir-cuatro.mjs` (teléfono de 390 × 844, Chromium, contra una copia local) sobre el código de `cc09354`, el 2026-12-29. Son guiones: repiten lo que se ve, no lo que una persona entiende.

**Lo que dice la tarjeta de la mesa:**

| Qué se hizo | La tarjeta |
|---|---|
| dos personas con la misma llave | Mesa · 1 · Comanda lista · 0 min · 2 comensales · Entraron 2 de 4 · 0 min sin acciones |
| dos personas, una llave para cada una | Mesa · 3 · Comanda lista · 0 min · 2 comensales · Entraron 1 de 4 · 0 min sin acciones |

## Otras cosas del registro

- La primera corrida se cortó sola: el programa `claude` le metió al visitante un recordatorio suyo («el usuario no sabe de ti hace rato») después de cinco pasos callados. Se apagó y se repitió; ésta es la repetición. En las dos hizo el mismo recorrido y tuvo la misma duda.
- Subió el precio y marcó el platillo agotado sin una sola duda: 10 acciones desde que abrió la página.
- Para saber qué estaban pidiendo tuvo que abrir la mesa: con varias ocupadas, serían varias.

## Cómo terminó

<img src="2026-12-29-visitante-duena-sin-tecnologia/15-final.jpg" alt="pantalla final" width="260">

## Consumo

| Dato | Valor |
|---|---|
| Modelo y esfuerzo | `claude-sonnet-5-6`, medium |
| Tokens de entrada | 26 |
| Tokens de salida | 1,584 |
| Tokens de caché leídos | 62,736 |
| Tokens de caché escritos | 9,358 |
| Costo estimado por el CLI | 0.06 USD |
| Primera petición | 1,866 tokens |
| Peticiones revisadas / sin revisar / con algo de fuera | 12 / 0 / 0 |
| Tiempo del visitante / con montar y desmontar | 0 min 21 s / 0 min 34 s |
| Peso de las capturas guardadas aquí | 44 KB (2) |

## Límites de esta corrida

- Una corrida de un personaje: lo que no tropezó no está descartado.
- La gente de la mesa es guion, sin modelo: sus tiempos y frases son los que se les escribieron, y van más rápido que una cena.
- Es Chromium en la nube con ancho de teléfono, no un teléfono.
- La herramienta no enseña lo que dura poco: espera a que acaben las animaciones antes de la captura. Un aviso de dos segundos nunca lo ve el visitante.
