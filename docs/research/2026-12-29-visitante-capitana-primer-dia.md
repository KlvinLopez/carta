# Visitante sin guion: la capitana en su primer día (T-4.68)

> Lo genera `pruebas/visitantes/informe.mjs` con `2026-12-29-visitante-capitana-primer-dia/corrida.json` (la corrida) y `2026-12-29-visitante-capitana-primer-dia/juicio.json` (lo que juzga quien la revisó). Son **sospechas**, no fallos: cada una se repite a mano antes de anotarla.

## En corto

- **Qué quería (sus palabras):** Atender la mesa 5 hasta que se fueran y ver cómo va el turno.
- **Si lo logró (según él):** Sí. Di entrada, atendí la comanda y la llamada, marqué servida, registré los dos pagos en efectivo ($405 y $150) y dejé la mesa libre. Turno: 1 comanda, 1 servida, 1 mesa, 1 llamada, 7 s de atención media. Dudas: cómo saber cuándo la comida está lista; «Turno» no cambió la pantalla estando dentro de una mesa; y el turno no muestra dinero ni propinas.
- **Lo que quedó en la base (no es su palabra):** comensales que entraron, 2; comandas: servida; llamadas: atendida; pagos validados, 2; mesa liberada.
- **Acciones:** 39 de 60; dudas que anotó: 3; duró 2 min 35 s.
- **Consumo del visitante:** 0.17 USD (estimación del CLI, no una factura).

## Qué se le dijo

> Eres Marisol y hoy es tu primer día como capitana de meseros en un restaurante. Traes en la mano tu teléfono con la aplicación del restaurante abierta. Tu PIN es <pin>. Hay gente en la mesa 5.
> Sabes de restaurantes, pero nunca has usado esta aplicación y no quieres equivocarte delante de la gente.
> Quieres atender la mesa 5 hasta que se vayan y, al final, saber cómo va el turno.
> 
> Tienes un teléfono en la mano. Sólo puedes mirar la pantalla, tocar un punto, escribir, deslizar, volver atrás, esperar unos segundos, enseñarle la pantalla a la gente de la mesa. No sabes de la aplicación más que lo que ves en la pantalla y lo que oigas.
> Actúa como esa persona, no como alguien que prueba programas: haz lo que de verdad harías.
> Si algo te hace dudar (no sabes dónde tocar, no entiendes algo, no pasa lo que esperabas o no encuentras lo que buscas), anótalo con `dudar` en ese momento, con la pantalla delante, y sigue. No anotes dudas que no tuviste.
> Cuando termines lo que querías hacer, o te rindas, usa `terminar` y di qué querías y si lo lograste.
> Tienes como mucho 60 acciones. Habla poco: haz.
> 
> Empieza tu turno. Hay gente en la mesa 5.

## Sospechas, de la más grave a la menos

La gravedad es juicio mío. «Vio» sale del registro; «Supongo» es mi lectura y puede estar mal.

### 1. Con una mesa abierta, tocar «Turno» no cambia la pantalla · gravedad media

**Dónde:** acción 37, pantalla detalle de la mesa, con las pestañas de la capitana.

**Vio y anotó (sus palabras):**

> Toqué «Turno»: el botón se marcó, pero la pantalla sigue mostrando la Mesa 5. No veo cómo va el turno.

**Supongo:** Es un fallo: la pestaña cambia un estado y no la dirección, y con una mesa abierta la dirección manda. «Mesas» tampoco sale de la mesa.

**Para repetirlo:** Con una mesa abierta, tocar «Turno», «Mesas» y «← Mesas». Repetido el 29 de diciembre sin modelo con `pruebas/visitantes/repetir-cuatro.mjs`. Sale igual; desde la lista de mesas las dos funcionan.

<img src="2026-12-29-visitante-capitana-primer-dia/39-duda-02.jpg" alt="Con una mesa abierta, tocar «Turno» no cambia la pantalla" width="260">

### 2. No sabe si la app avisa cuando la comida está lista ni quién marca «Servida» · gravedad media

**Dónde:** acción 23, pantalla la comanda, en el detalle de la mesa.

**Vio y anotó (sus palabras):**

> La comanda dice «En cocina» y no sé si la app me va a avisar cuando los platos estén listos, ni si «Servida» la marco yo al llevarlos.

**Supongo:** No hay pantalla de cocina, así que nadie avisa. «Servida» se lee como un estado y no como algo que toca quien lleva los platos. Al mesero del primer informe le pasó lo mismo: van dos de dos.

**Para repetirlo:** No hace falta: es lo que la app hace hoy. Si se entiende, lo dice un mesero de verdad.

<img src="2026-12-29-visitante-capitana-primer-dia/24-duda-01.jpg" alt="No sabe si la app avisa cuando la comida está lista ni quién marca «Servida»" width="260">

### 3. El turno no dice cuánto se cobró · gravedad baja

**Dónde:** acción 39, pantalla «Turno de hoy».

**Vio y anotó (sus palabras):**

> En «Turno de hoy» no aparece cuánto se cobró ($555) ni las propinas; no sé dónde ver el dinero del turno.

**Supongo:** No es un fallo: el resumen del turno (US-26) cuenta comandas, mesas, llamadas y tiempos, no dinero.

**Para repetirlo:** No hace falta.

<img src="2026-12-29-visitante-capitana-primer-dia/42-duda-03.jpg" alt="El turno no dice cuánto se cobró" width="260">

## Repetido a mano, sin modelo

Lo mide `pruebas/visitantes/repetir-cuatro.mjs` (teléfono de 390 × 844, Chromium, contra una copia local) sobre el código de `cc09354`, el 2026-12-29. Son guiones: repiten lo que se ve, no lo que una persona entiende.

**Las pestañas de la capitana:**

| Qué se tocó | Pestaña marcada | Se ve |
|---|---|---|
| control: «Turno» desde la lista | Turno | Turno de hoy |
| control: «Mesas» desde el turno | Mesas | la lista de mesas |
| con una mesa abierta, «Mesas» | Mesas | el detalle de la mesa |
| con una mesa abierta, «Turno» | Turno | el detalle de la mesa |
| y después «← Mesas» | Turno | Turno de hoy |

## Otras cosas del registro

- Hizo sola el ciclo entero, de dar la entrada a dejar la mesa limpia, en 36 acciones.
- Con la llamada de la mesa no se perdió, pero tuvo que subir a buscarla: es la primera sospecha del informe del mesero.

## Cómo terminó

<img src="2026-12-29-visitante-capitana-primer-dia/43-final.jpg" alt="pantalla final" width="260">

## Consumo

| Dato | Valor |
|---|---|
| Modelo y esfuerzo | `claude-sonnet-5-6`, medium |
| Tokens de entrada | 62 |
| Tokens de salida | 3,766 |
| Tokens de caché leídos | 385,966 |
| Tokens de caché escritos | 24,050 |
| Costo estimado por el CLI | 0.17 USD |
| Primera petición | 1,989 tokens |
| Peticiones revisadas / sin revisar / con algo de fuera | 30 / 0 / 0 |
| Tiempo del visitante / con montar y desmontar | 2 min 35 s / 2 min 50 s |
| Peso de las capturas guardadas aquí | 65 KB (4) |

## Límites de esta corrida

- Una corrida de un personaje: lo que no tropezó no está descartado.
- La gente de la mesa es guion, sin modelo: sus tiempos y frases son los que se les escribieron, y van más rápido que una cena.
- Es Chromium en la nube con ancho de teléfono, no un teléfono.
- La herramienta no enseña lo que dura poco: espera a que acaben las animaciones antes de la captura. Un aviso de dos segundos nunca lo ve el visitante.
