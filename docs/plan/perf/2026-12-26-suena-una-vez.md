# Una comanda suena una sola vez, y el aviso de fallo se va cuando todo está sano (T-4.95)

26 de diciembre de 2026. Lo escribe `docs/plan/perf/2026-12-26-suena-una-vez/informe.mjs` con las corridas de `salidas/`: ninguna cifra a mano. Todo se midió en la máquina de la sesión, con el atraso provocado; de WebKit, sólo el guion, en la CI.

## En corto

- **Cada comanda y cada llamada suena y se resalta una vez por pantalla abierta**, aunque desaparezca y vuelva. Vale igual para el personal y para el panel del dueño.
- **Una lectura que falla fuera del canal se reintenta sola** y el aviso de fallo se va con la primera que contesta. Antes se quedaba puesto con todo ya sano.
- **La desaparición sigue**, medida: hace falta que el otro worker se entere más de 500 ms tarde. No se quita: la variante que se probó tiene un hueco, y un atraso así no se ha visto sin provocarlo (abajo).
- **Quedan tres pantallas con el mismo defecto del aviso**: son de T-4.96 (abajo).

## Qué suena hoy, y qué prueba lo cuida

Las de `frontend/src/admin/pedidos/suena-una-vez.test.tsx` corren dos veces: en la app del personal y en el panel. Cada una comprueba lo que calla y también algo que sí suena.

| Qué | ¿Suena? | Prueba |
|---|---|---|
| Una comanda nueva, y otra de la misma mesa | Sí, una vez cada una | «otra comanda de la misma mesa y otra llamada de la misma mesa sí suenan» |
| Una llamada nueva, y otra de la misma mesa | Sí, una vez cada una | la misma |
| La que llegó sin red | Sí, al volver, una vez | «la que llegó mientras no había red suena al volver, una vez» |
| La que llegó con el servidor caído y la línea viva | Sí, en 25 s o menos desde que se compone | «las que llegan con el servidor caído suenan en 25 s o menos desde que se compone, una vez» |
| Una mesa sin movimiento, a su hora | Sí, aparte de las comandas | «una mesa sin movimiento sigue sonando a su hora, y aparte de las comandas» |
| Una comanda que falta en una lectura y vuelve | **Ya no** | «una comanda que falta en una lectura y vuelve en la siguiente no suena ni se resalta otra vez» |
| Una llamada que falta y vuelve | **Ya no** | «una llamada que falta en una lectura y vuelve en la siguiente, tampoco» |
| La ya atendida que un worker atrasado enseña como nueva | **Ya no** | «ni la que ya se atendió y un worker atrasado enseña otra vez como nueva» |
| Lo que ya estaba al abrir la pantalla | No, como antes | «lo que ya estaba al abrir la pantalla no suena, tampoco si desaparece y vuelve» |
| La que llega cuando otra persona ya la atendió | No, como antes | «la que llega cuando otra persona ya la atendió no suena, como hoy» |

**Cuándo se olvida lo que sonó.** Al salir la persona, al cambiar de restaurante y al recargar: vive en la pantalla abierta, no en el teléfono. Quien entra después empieza de cero. Además hay un tope de 500 comandas y llamadas [supuesto]: pasado, se olvida la que hace más que no se ve, y lo que está en pantalla no se olvida nunca. Olvidar una sólo cuesta que suene otra vez.

## La lectura que falló

Quien lee por su cuenta (tras una acción que no salió, por ejemplo) ahora se lo dice al canal, que reintenta a los 3 s y cada vez más espaciado, hasta 60 s. Si el servidor pide esperar (`Retry-After`), no se pregunta antes: ni por otro toque ni por un latido. Eso lleva un tope: si pide más de 60 s, se reintenta cada 60. Otro toque que falla no vuelve a contar la espera: sólo la alarga si el servidor pide más de lo que faltaba, y justo hasta ahí. Un aviso de cambio, volver a la app o a la red y rehacer una línea caída sí leen en el acto, como antes. Lo cuidan «la lectura de una acción propia falla con la línea sana: se reintenta a los 3 s y el aviso se va con la que contesta» y otras dos del mismo archivo.

**Un latido con algo nuevo no espera a ese reintento.** La primera versión de esta tarea lo hacía esperar, como pedía el encargo. En la revisión, la maestra B midió lo que costaba: si el servidor se compone justo después de un intento fallido, la comanda que llegó durante la caída no se ve ni suena hasta el siguiente, que puede ser un minuto después. Ahora:

- con la **misma** versión que se ve, el latido no lee: el aviso de fallo se quita con el reintento, a su hora;
- con **otra**, lee aunque falte para el reintento, y sólo espera lo que pidió el servidor.

| Código | Peor espera desde que el servidor se compone | Lecturas en 10 minutos de caída (seis comandas · una) |
|---|---|---|
| `master`, `2ff184b` | 25 s | 24 · 27 |
| Lo que se revisó, `152b4b2` | 60 s | 10 · 13 |
| Ahora | 25 s | 24 · 27 |

Medido con la línea simulada viva y las lecturas fallando sin `Retry-After`; el servidor se compone en cada segundo de los 90 siguientes a seis comandas en 24 s, y de los 200 siguientes a una sola (`peor-espera.test.ts`). El precio es una lectura más por latido, mientras el servidor falla. **Si también se cae la línea no hay latidos:** el teléfono pregunta solo y, tras varios fallos, cada 60 s como mucho; eso ya era así y no se tocó.

**Preguntando, también se reintenta la que no es del sondeo.** Son dos fallos que ya estaban en `master` y encontró la maestra B en la segunda revisión. Pasan cuando otra pestaña se queda con la línea y ésta sigue sólo preguntando:

- con la cuenta pagada, que no pregunta, si fallaba la lectura de ese momento o la de volver la red, nadie la repetía y el aviso se quedaba puesto. Ahora la repite el sondeo hasta que una contesta, y ahí se acaba;
- si a esa lectura el servidor le pedía esperar, el sondeo ya programado salía antes. Ahora espera lo que pidió.

**Quién más lee por su cuenta:**

| Pantalla | Cómo queda |
|---|---|
| Las mesas del personal y del panel (`usePiso`) | Arreglado aquí: es el mismo código |
| La mesa del comensal (`useEntrada.releer`) | Bien: no pone ningún aviso; el canal sigue su camino y «Yo pago la de Ana» insiste sola |
| El menú del comensal | Bien: si falla, se queda el que se ve y se vuelve a pedir solo |
| El detalle del platillo | Bien: sin red reintenta al volver; ante otro fallo lo dice y tiene su botón |
| La tarjeta del resumen del panel (`useLectura`) | Bien: tiene su botón «Reintentar» y relee al volver a la pestaña |
| Los teléfonos de Ajustes → Avisos | Bien: relee al volver la pestaña o la red |
| El aviso «Nadie va a recibir avisos» del panel | Bien: si no puede preguntar, no cambia lo que decía |
| **El detalle de la mesa** | **Mismo defecto.** Una hora después, con la línea sana, sigue «No pudimos actualizar esta mesa. Seguimos intentando.» y no hubo otra lectura |
| **La pestaña «Turno» del capitán** | **Mismo defecto.** Una hora después, con la línea sana, sigue «No pudimos hacerlo. Inténtalo de nuevo en un momento.» y no hubo otra lectura |
| **La hoja de la cuenta del comensal, todavía sin cerrar** | **Mismo defecto.** Una hora después, con la línea sana, sigue «No pudimos completar la acción. Inténtalo de nuevo.» y no hubo otra lectura |

Las tres últimas se comprobaron con `otras-lecturas.test.tsx`. El aviso se quita cuando algo cambia en la mesa o en el restaurante, o al volver a abrir la pantalla. No se tocaron: están fuera de los archivos de esta tarea.

## La desaparición, medida

Con la línea abierta en el worker atrasado, algo hace leer al teléfono y le contesta el que va al día: la comanda se ve y suena. Lo último que anunció su línea es lo de antes, así que repite pidiendo eso, y se lo da el atrasado. La comanda desaparece hasta que ese worker se entera.

En Chromium, con 1,000 ms de atraso y al volver la red (medianas de 5 vueltas, desde que el comensal confirma):

```
150 ms                                  531 ms                                  1,035 ms
┌───────────────────────────────────┐   ┌───────────────────────────────────┐   ┌───────────────────────────────────┐
│ Mesa 1                            │ → │ Mesa 1                            │ → │ Mesa 1                            │
│ Comanda lista · 0 min             │   │ Ordenando · 0 de 1 listos         │   │ Comanda lista · 0 min             │
└───────────────────────────────────┘   └───────────────────────────────────┘   └───────────────────────────────────┘
suena, una vez                          no se ve la comanda                     antes sonaba otra vez
```

**Con los dos workers simulados** (3,000 corridas por renglón, la línea siempre en el atrasado). Al volver la red y tras una acción propia sale lo mismo:

| Atraso | Desaparece | Mediana | p95 | La más larga | Con la variante |
|---|---|---|---|---|---|
| 100 ms | 0 de 3,000 | — | — | — | 0 de 3,000 |
| 200 ms | 0 de 3,000 | — | — | — | 0 de 3,000 |
| 300 ms | 0 de 3,000 | — | — | — | 0 de 3,000 |
| 400 ms | 0 de 3,000 | — | — | — | 0 de 3,000 |
| 500 ms | 0 de 3,000 | — | — | — | 0 de 3,000 |
| 600 ms | 31 de 3,000 | 215 ms | 555 ms | 730 ms | 0 de 3,000 |
| 700 ms | 110 de 3,000 | 245 ms | 585 ms | 835 ms | 0 de 3,000 |
| 1,000 ms | 313 de 3,000 | 380 ms | 725 ms | 1,075 ms | 0 de 3,000 |
| 1,500 ms | 387 de 3,000 | 790 ms | 1,165 ms | 1,545 ms | 0 de 3,000 |
| 3,000 ms | 392 de 3,000 | 2,120 ms | 2,585 ms | 2,965 ms | 0 de 3,000 |

Hasta 500 ms no pasa; a los 600 ms empieza. Dura, más o menos, lo que falte para que el atrasado se entere.

**En Chromium, con las lecturas dirigidas** para que siempre toque el peor reparto (dos tonos son un aviso). Se midió antes de la ronda de revisión, que sólo cambió qué pasa cuando una lectura falla, y aquí no falla ninguna:

| Código | Atraso | Qué la hizo leer | Desapareció | Cuánto (de la más corta a la más larga) | Tonos |
|---|---|---|---|---|---|
| `master`, `2ff184b` | 700 ms | vuelve la red | 5 de 5 | 224 ms (132 a 244) | 4 |
| `master`, `2ff184b` | 700 ms | una acción propia | 5 de 5 | 151 ms (103 a 234) | 4 |
| `master`, `2ff184b` | 1,500 ms | vuelve la red | 5 de 5 | 991 ms (953 a 1,062) | 4 |
| `master`, `2ff184b` | 1,500 ms | una acción propia | 5 de 5 | 957 ms (920 a 1,020) | 4 |
| Ahora | 400 ms | vuelve la red | 0 de 5 | — | 2 |
| Ahora | 400 ms | una acción propia | 0 de 5 | — | 2 |
| Ahora | 500 ms | vuelve la red | 0 de 5 | — | 2 |
| Ahora | 500 ms | una acción propia | 0 de 5 | — | 2 |
| Ahora | 700 ms | vuelve la red | 5 de 5 | 201 ms (134 a 266) | 2 |
| Ahora | 700 ms | una acción propia | 5 de 5 | 192 ms (157 a 221) | 2 |
| Ahora | 1,000 ms | vuelve la red | 5 de 5 | 504 ms (465 a 558) | 2 |
| Ahora | 1,000 ms | una acción propia | 5 de 5 | 478 ms (405 a 533) | 2 |
| Ahora | 1,500 ms | vuelve la red | 5 de 5 | 1,004 ms (926 a 1,076) | 2 |
| Ahora | 1,500 ms | una acción propia | 5 de 5 | 974 ms (915 a 1,045) | 2 |
| Ahora | 3,000 ms | vuelve la red | 5 de 5 | 2,524 ms (2,424 a 2,529) | 2 |
| Ahora | 3,000 ms | una acción propia | 5 de 5 | 2,507 ms (2,433 a 2,545) | 2 |
| Con la variante | 700 ms | vuelve la red | 0 de 5 | — | 2 |
| Con la variante | 700 ms | una acción propia | 0 de 5 | — | 2 |
| Con la variante | 1,500 ms | vuelve la red | 0 de 5 | — | 2 |
| Con la variante | 1,500 ms | una acción propia | 0 de 5 | — | 2 |

**Cuánto pesa:** todo lo de arriba provoca el atraso. Con carga natural, el mayor que se midió entre dos workers es de 270 ms (encargo de T-4.87, `04` §8). En staging no se ha medido.

## Por qué no se hizo la variante «pedir lo que se ve»

**La idea.** La repetición sigue siendo una y sigue diciendo qué versión espera, como pide AC-40.2. Cambia cuál dice cuando lo anunciado ya se veía desde 300 ms o más antes de salir la lectura (más que los 250 ms durante los que el servidor da por buena una copia vieja, `PUERTA_VERSION_S`): entonces toma lo que trajo por más nuevo y pide eso. En las corridas de arriba quita todas las desapariciones.

**La maestra B decidió que no, por ahora** (26 de diciembre de 2026):

1. **Tiene un hueco.** «Lo que trajo es más nuevo» sólo vale si la lectura dijo que esperaba lo que se veía, y la de respaldo no lo dice. Con un latido sin versión, la pantalla en `"v3"` y esa lectura contestada por un worker atrasado con `"v2"`: hoy la repetición pide `"v3"` y se corrige en 400 ms; con la variante pide `"v2"` y la pantalla se queda en lo viejo hasta el siguiente aviso o respaldo. Si ese worker no se entera, no se corrige: se miró 10 minutos (`hueco-de-la-variante.test.ts`). Las corridas al azar no lo vieron porque ahí el latido siempre trae versión.
2. **Lo que quita casi no pasa:** pide más de 500 ms de atraso. Y ya no vuelve a sonar, que era lo que confundía al mesero.
3. **`canal.ts` lo usan tres pantallas:** una regla más por tiempo pide una razón más fuerte que un parpadeo que se corrige solo.

**Cuándo se reabre:** si en staging se mide un atraso de más de 500 ms. Al parche (`variantes/pedir-lo-que-se-ve.patch`, 45 líneas) **le falta exigir que la lectura llevara la versión que se veía**. Cambiaría además lo que esperan dos pruebas de `canal.test.ts`, y el control de las de `dos-workers.test.tsx` y del paso Q, que hoy exigen ver la desaparición.

**Al azar**, con 3,000 corridas por renglón (un retroceso es una pantalla que enseña algo más viejo que lo que ya enseñaba):

| Código | Pantalla | Atraso | Atoradas | Sonidos de más | Retrocesos | Lecturas |
|---|---|---|---|---|---|---|
| Ahora | el piso | 270 ms | 0 | 0 | 27 | 22,567 |
| Con la variante | el piso | 270 ms | 0 | 0 | 27 | 22,569 |
| Ahora | el piso | 700 ms | 0 | 0 | 109 | 23,108 |
| Con la variante | el piso | 700 ms | 0 | 0 | 76 | 22,968 |
| Ahora | la mesa | 270 ms | 0 | 0 | 82 | 10,513 |
| Con la variante | la mesa | 270 ms | 0 | 0 | 82 | 10,513 |
| Ahora | la mesa | 700 ms | 0 | 0 | 146 | 10,711 |
| Con la variante | la mesa | 700 ms | 0 | 0 | 146 | 10,705 |
| Ahora | la mesa de quien pide | 0 ms | 0 | 0 | 75 | 13,683 |
| Con la variante | la mesa de quien pide | 0 ms | 0 | 0 | 75 | 13,683 |
| Ahora | la mesa de quien pide | 700 ms | 0 | 0 | 294 | 13,589 |
| Con la variante | la mesa de quien pide | 700 ms | 0 | 0 | 290 | 13,585 |

## Cómo se comprobó

- **En rojo primero:** con el `usePiso.ts` y el `canal.ts` de `master`, 57 de estas pruebas fallan y 34 pasan (`salidas/pruebas-en-rojo.txt`). Con el `canal.ts` que se revisó fallan 20 (`salidas/pruebas-en-rojo-ronda.txt`).
- **Mutaciones:** 71 formas de romper las reglas, todas notadas (`salidas/mutaciones.tsv`), incluidas las que pide la tarea.
- **Ninguna prueba corría con la línea sorda.** El canal descarta en silencio una versión de más de 200 caracteres, y la del servidor simulado crecía con cada comanda: con cinco sin atender ya no cabía. En toda la suite del frontend no pasó en ninguna; la más larga que se mandó fue de 169 caracteres, y los 4 mensajes ilegibles de los 22,603 los mandan a propósito dos pruebas. Ahora esa versión es corta, como la de verdad, y el simulador da un error si manda algo que el canal no entiende.
- **En el navegador,** `verificar-personal.mjs`: 17 de 17 pasos en Chromium, en la sesión, y 17 en WebKit, en la CI de la rama (commit `d3868cb`, trabajo 160454202588): ese motor no está en el contenedor de la sesión. El paso Q es nuevo: la línea abierta en el worker atrasado. Con el código de antes sale en rojo.
- **En la suite,** las corridas al azar de `dos-workers.test.tsx` exigen cero sonidos de más y cero comandas calladas.

## Supuestos y datos por conseguir

| Qué | Hoy | Cómo se consigue |
|---|---|---|
| El tope de 500 | Supuesto | Comandas y llamadas por hora de un restaurante de verdad, en el piloto (T-4.7) |
| Cada cuánto un worker se entera más de medio segundo tarde | Hasta 270 ms con carga natural; en staging no se sabe | En staging, veinte líneas a la vez en la misma mesa y anotar a qué hora anuncia cada una la misma versión: la diferencia entre la primera y la última es el atraso |

## Cómo se rehace

```bash
D=docs/plan/perf/2026-12-26-suena-una-vez
node $D/mutaciones.mjs > $D/salidas/mutaciones.tsv
npm --prefix frontend run build
node $D/desaparicion.mjs $D/salidas/navegador.jsonl ahora        # y con otro dist: antes, variante
(cd frontend && CORRIDAS=3000 SALIDA=<archivo.jsonl> npx vitest run src/compartido/eventos/dos-workers.test.tsx)
(cd frontend && ETIQUETA=ahora SALIDA=<archivo.jsonl> npx vitest run …)        # peor-espera y hueco-de-la-variante: cómo, en cada archivo
node $D/informe.mjs
```
