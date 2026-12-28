# Visitante sin guion: el mesero distraído (T-4.68)

> Lo genera `pruebas/visitantes/informe.mjs` con `2026-12-28-visitante-mesero-distraido/corrida.json` (la corrida) y `2026-12-28-visitante-mesero-distraido/juicio.json` (lo que juzga quien la revisó). Son **sospechas**, no fallos: cada una se repite a mano antes de anotarla.

## Antes de creerle: el aislamiento no está comprobado entero (AC-46.6)

De lo que el CLI le mandó al modelo, la revisión miró **1** petición y dejó **26 sin mirar**, que después se borraron. La causa: hablando con la API de verdad, el CLI manda tras la primera petición sólo lo nuevo («Message Threads») y esas peticiones no traen ni el encargo ni las acciones. Con la API de mentira de las pruebas ese modo se apaga solo, por eso no se vio antes de correr.

**Indicio, no prueba:** todo lo que entró en su contexto en la corrida (encargo, acciones, capturas y lo que escribió) suma 27,566 tokens de caché escritos. El `CLAUDE.md` del repositorio, que es lo que más daño haría colado, pesa unos 35,000 [supuesto: 4 letras por token], así que no pudo entrar entero; unas líneas sueltas sí cabrían.

**Arreglo:** La herramienta ya apaga ese modo, corta en la segunda petición si volviera y no da por buena una corrida con peticiones sin revisar; una prueba lo reproduce con el CLI de verdad y un intermediario local. No se ha vuelto a correr con modelo: la repetición permitida ya estaba usada.

## En corto

- **Qué quería (sus palabras):** Atender la mesa 5 hasta que se fueran y no quedara nada pendiente.
- **Si lo logró (según él):** Sí. Les di el número, atendí la comanda, contesté su llamada, marqué la comida como servida, cobré $405 a Ana y $150 a Beto y dejé la mesa libre. Dudas: no se ve cuánto falta para que salga la comida, y «Comanda lista» me confundió cuando la comanda era nueva. Tampoco vi aviso de que la comida ya estuviera lista: la marqué servida por mi cuenta.
- **Lo que quedó en la base (no es su palabra):** comensales que entraron, 2; comandas: servida; llamadas: atendida; pagos validados, 2; mesa liberada.
- **Acciones:** 45 de 60; dudas que anotó: 1; duró 6 min 56 s.
- **Consumo del visitante:** 0.19 USD (estimación del CLI, no una factura).

## Qué se le dijo

> Eres Lupita y trabajas de mesera en un restaurante. Traes en la mano tu teléfono con la aplicación del restaurante abierta. Tu PIN es <pin>. Hay gente en la mesa 5.
> Eres distraída: traes varias cosas en la cabeza, tardas en volver al teléfono y a veces tocas lo primero que ves.
> Tu trabajo ahorita es atender a la mesa 5 hasta que se vayan y no te quede nada pendiente con ellos.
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

### 1. La llamada de la mesa suena y, con la pantalla abajo, no se ve nada · gravedad alta

**Dónde:** acción 17, pantalla detalle de la mesa 5.

**Vio (del registro):** Oyó «Tu teléfono sonó» (acción 17) con la mesa 5 abierta y la pantalla abajo, en la comanda. Esperó otros 20 s (18), subió (19 y 20) y entonces encontró «La mesa llama» y tocó «Atender» (21). No lo anotó como duda. Que lo visible no cambiara al sonar **no sale del registro de esta corrida**: sale de repetirlo sin modelo (abajo, «Repetido a mano»).

**Supongo:** El aviso de la llamada es una tarjeta arriba del detalle de la mesa; no hay nada fijo a la vista. Alguien con prisa puede oír el sonido, no ver por qué y seguir en lo suyo.

**Para repetirlo:** Mesa 5 con dos comensales y la comanda atendida; en el teléfono del mesero, bajar hasta «Servida»; desde un comensal, «Llamar al mesero»; mirar si cambia algo de lo visible.

<img src="2026-12-28-visitante-mesero-distraido/17-paso-17.jpg" alt="La llamada de la mesa suena y, con la pantalla abajo, no se ve nada" width="260">

### 2. «Comanda lista» se lee como «comida lista» cuando la comanda es nueva · gravedad media

**Dónde:** acción 13, pantalla detalle de la mesa 5.

**Vio (del registro):** Al sonar el teléfono, arriba de la mesa decía «Comanda lista · 0 min»; más abajo, la comanda decía «Nueva». Lo anotó dentro de su duda (acción 24) y lo repitió al terminar.

**Supongo:** El nombre es el de AC-30.10 (decisión C3 de Calvin): la mesa terminó de armar el pedido y falta atenderlo. A quien no lo sabe le suena a que la cocina ya terminó. Cambiarlo es de Calvin.

**Para repetirlo:** Con una ronda recién enviada, preguntar a un mesero de verdad qué cree que significa «Comanda lista». Es de una sola corrida: un guion no puede repetir lo que alguien entiende.

<img src="2026-12-28-visitante-mesero-distraido/13-paso-13.jpg" alt="«Comanda lista» se lee como «comida lista» cuando la comanda es nueva" width="260">

### 3. La comanda nueva llega al pie de la primera pantalla y hay que bajar para atenderla · gravedad media

**Dónde:** acción 13, pantalla detalle de la mesa 5.

**Vio (del registro):** Sonó en la acción 13. La captura de esa acción ya enseña «Comanda 1 · Nueva» al pie, sin su botón; deslizó media pantalla dos veces (14 y 15) y tocó «Atender» en la 16. Antes de la comanda van el encabezado, los botones de la mesa y una tarjeta por comensal.

**Supongo:** Con más comensales queda más abajo: las alturas medidas están en «Repetido a mano». No falló: encontró el botón.

**Para repetirlo:** Mesa con cuatro comensales y una ronda sin atender, en un teléfono de 390 × 844.

<img src="2026-12-28-visitante-mesero-distraido/13-paso-13.jpg" alt="La comanda nueva llega al pie de la primera pantalla y hay que bajar para atenderla" width="260">

### 4. No se sabe cuánto falta para que salga la comida · gravedad baja

**Dónde:** acción 24, pantalla detalle de la mesa 5.

**Vio y anotó (sus palabras):**

> Me preguntan cuánto le falta a la comida y aquí sólo veo «En cocina · 1 min», no cuándo sale. Además, antes de atender la comanda arriba decía «Comanda lista» aunque la comanda era «Nueva», y me confundió.

**Supongo:** Es el alcance: la v1 no tiene pantalla de cocina ni tiempos estimados; «En cocina · 1 min» dice cuánto lleva. No es un fallo.

**Para repetirlo:** No hace falta: es lo que la app hace hoy.

<img src="2026-12-28-visitante-mesero-distraido/25-duda-01.jpg" alt="No se sabe cuánto falta para que salga la comida" width="260">

## Repetido a mano, sin modelo

Lo mide `pruebas/visitantes/repetir-mesero.mjs` (teléfono de 390 × 844, Lupita dentro, Chromium) sobre el código de `cc09354`, el 2026-12-28. Son guiones: repiten lo que se ve, no lo que una persona entiende.

**Cuánto hay que bajar para llegar a «Atender»** (una ronda sin atender y 2 platillos por persona):

| Comensales | Desde el inicio de la página hasta el botón |
|---|---|
| 1 | 907 px |
| 2 | 1,229 px |
| 4 | 1,873 px |

**Con el detalle de la mesa 2 abierto, 4 s después de cada aviso:**

| Aviso | Dónde estaba la pantalla | ¿Sonó? | Texto visible |
|---|---|---|---|
| Llama la misma mesa | al final | sí | idéntico |
| Llama otra mesa | arriba | sí | idéntico |
| Otra mesa manda una comanda | arriba | sí | idéntico |

## Otras cosas del registro

- Entrar con su PIN, encontrar la mesa 5 y enseñar las cifras le tomó 11 acciones, sin ninguna duda anotada.
- Entre las acciones 22 y 33 sólo esperó a que la app le avisara que la comida estaba lista; ese aviso no existe (no hay pantalla de cocina) y al final la marcó «Servida» por su cuenta.
- Tocó «Sí, cobré $405.00» (acción 40) antes de recibir la frase «Aquí le dejo el dinero de los dos» (acción 41). Puede ser sólo el orden en que le llegan las frases del guion: no lo cuento como sospecha.
- Lo mío, no suyo: en las capturas, el encabezado («Agotado», «Cambiar de persona», «Salir», «← Mesas») se lleva cerca de un tercio de la pantalla antes de «Mesa 5».

## Cómo terminó

<img src="2026-12-28-visitante-mesero-distraido/47-final.jpg" alt="pantalla final" width="260">

## Consumo

| Dato | Valor |
|---|---|
| Modelo y esfuerzo | `claude-sonnet-5-6`, medium |
| Tokens de entrada | 56 |
| Tokens de salida | 4,184 |
| Tokens de caché leídos | 392,930 |
| Tokens de caché escritos | 27,566 |
| Costo estimado por el CLI | 0.19 USD |
| Primera petición | 2,088 tokens |
| Peticiones revisadas / sin revisar / con algo de fuera | 1 / 26 / 0 |
| Tiempo del visitante / con montar y desmontar | 6 min 56 s / 7 min 10 s |
| Peso de las capturas guardadas aquí | 87 KB (4) |

## Lo que costarían los otros cuatro (supuesto)

No se han corrido. **Supongo** que cada uno cuesta como éste (0.19 USD) y que, en el peor caso, llega al tope de 60 acciones a 0.0043 USD por acción (0.26 USD). Los cuatro juntos: **unos 0.77 USD, y hasta 1.02 USD si todos llegan al tope**. La cuenta se queda corta si la caché rinde menos, porque cada acción carga las pantallas anteriores y las corridas largas pesan más por acción. **Dato por conseguir:** correrlos (una vez cada uno).

## Límites de esta corrida

- Una corrida de un personaje: lo que no tropezó no está descartado.
- Las sospechas primera y tercera se repitieron sin modelo (`pruebas/visitantes/repetir-mesero.mjs`); la de «Comanda lista» es de una sola corrida.
- Los dos comensales son guion, sin modelo: sus tiempos y frases son los que se les escribieron.
- Es Chromium en la nube con ancho de teléfono, no un teléfono: ni el sonido ni la vibración se comprueban; «Tu teléfono sonó» se lo dice la herramienta cuando la app lanza su alerta.
- La primera corrida se cortó antes de la primera petición (el CLI cargaba un plugin que la herramienta no apagaba) y no costó tokens; la que se informa es la repetición permitida.
