# La lectura dice qué versión espera (T-4.87)

Escrito por [`2026-12-25-version-esperada/informe.mjs`](2026-12-25-version-esperada/informe.mjs) con las corridas de [`salidas/`](2026-12-25-version-esperada/salidas/). El «antes» es `master` en `0bdb8b5` y el «después», la rama de la tarea en `552c577`, antes de la ronda de revisión; lo medido después de ella lo dice. Todo se midió el 25 de diciembre de 2026 en el contenedor de la sesión: dos workers de uvicorn en los núcleos 0 y 1, los robots en el 2 y PostgreSQL 16 sin fijar. **No es Railway:** sirve para comparar el antes y el después.

## Con un worker atrasado 700 ms, en el navegador

Los pasos nuevos de `verificar-eventos.mjs` y `verificar-personal.mjs`, tal como salieron con el código de antes. El paso L se repitió en la sesión con el guion corregido: en la CI le faltaba un toque en la pantalla y sin él ningún navegador deja sonar, así que su «sonar» no decía nada.

- CI, Chromium, trabajo 160026418070 (`d457707`): un cambio se ve en menos de 5 s aunque el otro worker, atrasado, conteste todas las lecturas (en su memoria 200, visto true a los 25064 ms, lecturas a los 10, 316, 25010 ms)
- CI, Chromium, trabajo 160026418070 (`d457707`): un cambio que pasó con la app oculta se ve en menos de 5 s al volver, aunque conteste el otro worker, atrasado (en su memoria 200, visto true a los 25045 ms, lecturas a los 3, 21, 332, 25020 ms)
- CI, WebKit, trabajo 160026418211 (`d457707`): un cambio se ve en menos de 5 s aunque el otro worker, atrasado, conteste todas las lecturas (en su memoria 200, visto true a los 25069 ms, lecturas a los 9, 313, 25009 ms)
- CI, WebKit, trabajo 160026418211 (`d457707`): un cambio que pasó con la app oculta se ve en menos de 5 s al volver, aunque conteste el otro worker, atrasado (en su memoria 200, visto true a los 25033 ms, lecturas a los 3, 15, 320, 25016 ms)
- En la sesión, Chromium: L. con el otro worker atrasado, una comanda nueva se ve y suena en menos de 5 s ([las dos lecturas | sólo comandas] [{"enMemoria":200,"ver":25169,"sonar":25171},{"enMemoria":200,"ver":null,"sonar":null}])

El plazo es de 5 s (AC-40.2 y AC-13.4). `null` es que no pasó en los 30 s que espera el guion. Con el código nuevo, en verde en los dos motores:

- CI, Chromium, trabajo 160074746718 (`552c577`, antes de la ronda de revisión): verificar-eventos, 18 pasos, 0 saltados; verificar-personal, 12 pasos, 0 saltados
- CI, WebKit, trabajo 160074746829 (`552c577`, antes de la ronda de revisión): verificar-eventos, 18 pasos, 0 saltados; verificar-personal, 12 pasos, 0 saltados
- CI, Chromium, trabajo 160161039332 (`58e9723`, con la ronda y el control del atraso): verificar-eventos, 18 pasos, 0 saltados; verificar-personal, 13 pasos, 0 saltados
- CI, WebKit, trabajo 160161039389 (`58e9723`, con la ronda y el control del atraso): verificar-eventos, 18 pasos, 0 saltados; verificar-personal, 13 pasos, 0 saltados

**Un verde que no prueba nada también es rojo.** Los pasos comprueban que el otro worker seguía contestando lo de antes 100 ms después de la escritura, y que le tocó alguna lectura que decía qué versión espera. Con un servidor que no mira la versión, lo que sale es distinto según haya atraso o no:

- El otro worker, sin ningún atraso: un cambio se ve en menos de 5 s aunque el otro worker, atrasado, conteste todas las lecturas (no se ejerció el atraso: el otro iba atrasado false, le tocaron 1, visto true a los 193 ms, lecturas a los 18 ms)
- El otro worker, sin ningún atraso: un cambio que pasó con la app oculta se ve en menos de 5 s al volver, aunque conteste el otro worker, atrasado (no se ejerció el atraso: el otro iba atrasado false, le tocaron 1, visto true a los 189 ms, lecturas a los 132 ms)
- El otro worker, sin ningún atraso: M. al volver la red con el otro worker atrasado, la comanda que ya se veía no desaparece ni suena otra vez (no se ejerció el atraso: se vio a los 137 ms, la red volvió a los 142 ms, 0 miradas sin verla, 2 tonos)
- El otro worker, sin ningún atraso: L. con el otro worker atrasado, una comanda nueva se ve y suena en menos de 5 s (no se ejerció el atraso: [las dos lecturas | sólo comandas] [{"ibaAtrasada":false,"leTocaron":4,"ver":202,"sonar":204},{"ibaAtrasada":false,"leTocaron":2,"ver":195,"sonar":196}])
- El otro worker, atrasado: un cambio se ve en menos de 5 s aunque el otro worker, atrasado, conteste todas las lecturas (el otro iba atrasado true, le tocaron 3, visto true a los 25089 ms, lecturas a los 22, 449, 25021 ms)
- El otro worker, atrasado: un cambio que pasó con la app oculta se ve en menos de 5 s al volver, aunque conteste el otro worker, atrasado (el otro iba atrasado true, le tocaron 4, visto true a los 25193 ms, lecturas a los 111, 135, 555, 25135 ms)
- El otro worker, atrasado: M. al volver la red con el otro worker atrasado, la comanda que ya se veía no desaparece ni suena otra vez (se vio a los 115 ms, la red volvió a los 120 ms, 135 miradas sin verla, 2 tonos)
- El otro worker, atrasado: L. con el otro worker atrasado, una comanda nueva se ve y suena en menos de 5 s ([las dos lecturas | sólo comandas] [{"ibaAtrasada":true,"leTocaron":10,"ver":25113,"sonar":25114},{"ibaAtrasada":true,"leTocaron":6,"ver":25101,"sonar":25102}])

## Lo que encontró la revisión: tres huecos en el teléfono

La garantía del servidor aguantó. En el teléfono había tres maneras de quedarse con lo viejo que ni las pruebas ni los pasos del navegador ejercitaban, porque dependen del orden en que llegan las respuestas:

1. **Otra respuesta borraba la versión.** La hora del servidor y `X-Carta-Version` de una lectura se guardaban en una variable común a todo el servicio del personal. Si la respuesta de otra petición («Atender») llegaba mientras bajaba el cuerpo de las comandas, la versión desaparecía y las dos lecturas se daban por cuadradas sin serlo. Ahora salen de su propia respuesta, y unas comandas que no dicen de qué versión son no cuadran: cuestan una repetición por aviso y una lectura por latido.
2. **Un aviso que no pedía nada se olvidaba.** Al terminar, la lectura se comparaba con lo que se anunció al pedirla. Si mientras volaba llegó otro aviso, y la pantalla ya tenía esa versión por su cuenta, nadie leía por él; después la lectura que volaba pintaba algo más viejo.
3. **Al volver la red o la app, la lectura no decía nada.** Si le contestaba el worker atrasado, la comanda que ya se veía desaparecía hasta el latido.

Los dos últimos son la misma regla, escrita una vez en `canal.ts`: una lectura que termina se compara con lo último que dijo la línea viva y, si no lo trae, se repite una vez. La de volver, además, dice qué versión se ve.

**El tercero, en el navegador** (paso M de `verificar-personal.mjs`, el otro worker atrasado 700 ms y el evento `online`), con el código que se revisó:

- En la sesión, Chromium: M. al volver la red con el otro worker atrasado, la comanda que ya se veía no desaparece ni suena otra vez (se vio a los 57 ms, la red volvió a los 62 ms, 133 miradas sin verla, 2 tonos)

Con el arreglo, en verde. El segundo no se deja provocar en el navegador sin fabricarlo: hay que ordenar a mano cuatro respuestas y que el worker atrasado tenga justo la foto de en medio. Lo cubren las pruebas con los hooks de verdad y las corridas de abajo.

**Corridas al azar** (`frontend/src/compartido/eventos/dos-workers.test.tsx`): `usePiso` y `useEntrada` de verdad contra dos workers simulados, uno atrasado, mientras entran cambios, la pantalla actúa, vuelve la red, se oculta y vuelve la app y se corta la línea. Los sucesos van apretados a propósito: **no es una frecuencia de la vida real**. Son 3,000 corridas por renglón, las mismas semillas para los tres códigos; el último es el de ahora. «Atorada» es que 5 s después del último suceso la pantalla no enseña lo que hay.

| Código | Pantalla | Atraso | Atoradas a los 5 s | Siguen tras el latido | Veces que algo visto se dejó de ver un momento | … porque la línea anunció una versión vieja | Avisos sonoros de más | Lecturas |
|---|---|---|---|---|---|---|---|---|
| Antes | el piso | 270 ms | 72 | 69 | 144 | — | 18 | 24,238 |
| Antes | el piso | 700 ms | 240 | 177 | 528 | — | 58 | 24,576 |
| Antes | la mesa | 270 ms | 6 | 5 | 98 | — | — | 11,527 |
| Antes | la mesa | 700 ms | 38 | 8 | 232 | — | — | 11,693 |
| Lo que se revisó | el piso | 270 ms | 2 | 0 | 33 | 18 | 6 | 22,954 |
| Lo que se revisó | el piso | 700 ms | 8 | 0 | 108 | 70 | 21 | 23,132 |
| Lo que se revisó | la mesa | 270 ms | 2 | 0 | 85 | 31 | — | 10,624 |
| Lo que se revisó | la mesa | 700 ms | 6 | 0 | 160 | 90 | — | 10,828 |
| Con la ronda de revisión | el piso | 270 ms | 0 | 0 | 27 | 19 | 6 | 22,567 |
| Con la ronda de revisión | el piso | 700 ms | 0 | 0 | 109 | 74 | 24 | 23,108 |
| Con la ronda de revisión | la mesa | 270 ms | 0 | 0 | 82 | 34 | — | 10,513 |
| Con la ronda de revisión | la mesa | 700 ms | 0 | 0 | 146 | 94 | — | 10,711 |

**Lo que queda:** 364 parpadeos en 12,000 corridas, y se arreglan solos. En 221 es la propia línea, abierta en el worker atrasado, la que anuncia una versión vieja: el teléfono la pide y se la dan, hasta que ese worker procesa el aviso siguiente. Los `ETag` no dicen cuál es más nuevo, así que el teléfono no lo puede saber.

**Lo que no cambia:** el respaldo, el sondeo y la lectura de antes de recrear una línea siguen sin esperar ninguna versión, así que un corte masivo cuesta lo mismo (abajo, medido otra vez).

## La segunda vuelta: lo que se manda en `If-None-Match`

**La mesa del comensal se podía quedar vieja sin ningún worker atrasado, y lo introdujo esta tarea.** Está agregando un platillo cuando sale una lectura lenta; termina; «Yo pago la de Ana» relee y pinta todo al día, y el canal anota esa versión; llega la lectura lenta, que por haber salido antes de que terminara el platillo pinta la mesa de antes con la orden de ahora (T-4.69) y se pide otra. Esa otra decía «ya tengo la de ahora», el servidor contestaba 304 y la pantalla se quedaba con la mesa vieja: ningún latido la corregía. **Lo que se manda es ahora la versión de lo que se ve, y si lo que se ve es de dos versiones, ninguna.**

Con la misma regla había dos casos más, los dos con un cambio que se deshace: un 304 que llega después de que la pantalla pintó otra cosa, en el comensal; y una lectura del piso que esperaba su turno con la versión de antes de esperar.

Corridas al azar como las de arriba, 3,000 por renglón, con quien además agrega platillos y relee. «Atorada» es que la mesa **o** la orden propia no son las de ahora:

| Código | Atraso | Atoradas a los 5 s | Siguen tras el latido | Lecturas |
|---|---|---|---|---|
| `master`, `0bdb8b5` | 0 ms | 0 | 0 | 15,115 |
| `master`, `0bdb8b5` | 700 ms | 31 | 4 | 15,030 |
| Lo que se revisó, `56e2f12` | 0 ms | 47 | 47 | 13,916 |
| Lo que se revisó, `56e2f12` | 700 ms | 39 | 34 | 13,786 |
| Con la ronda de revisión, `63ab654` | 0 ms | 44 | 44 | 13,663 |
| Con la ronda de revisión, `63ab654` | 700 ms | 36 | 36 | 13,593 |
| Ahora | 0 ms | 0 | 0 | 13,683 |
| Ahora | 700 ms | 0 | 0 | 13,589 |

Cuesta lo mismo: 13,683 lecturas frente a 13,663 sin atraso, y 13,589 frente a 13,593 con 700 ms.

## Lo que queda sin arreglar: la comanda que se ve, desaparece y vuelve a sonar

Con la línea abierta en el worker atrasado, volver la red o una acción propia trae la comanda del worker que va al día, y suena. Después la repetición pide lo último que anunció la línea, que es lo de **antes**; el atrasado lo tiene, la comanda desaparece un momento y, cuando ese worker se entera, vuelve a sonar.

Medido por la maestra B el 25 de diciembre de 2026 en Chromium sobre `63ab654`, con dos API, atraso de 700 ms y las lecturas dirigidas: 3 de 3. Se ve a los 66 ms, desaparece a los 558 y se ve otra vez a los 809, con dos avisos sonoros. Aquí se repitió con los hooks de verdad y los dos workers simulados (`dos-workers.test.tsx`), la línea siempre en el atrasado y 3,000 corridas por renglón:

| Código | Qué hace releer | Atraso | Desaparece y vuelve a sonar | No se ve ni suena en 2.5 s |
|---|---|---|---|---|
| `master`, `0bdb8b5` | vuelve la red | 400 ms | 0 | 628 |
| `master`, `0bdb8b5` | vuelve la red | 700 ms | 0 | 752 |
| `master`, `0bdb8b5` | una acción propia | 400 ms | 0 | 35 |
| `master`, `0bdb8b5` | una acción propia | 700 ms | 0 | 9 |
| Lo que se revisó, `56e2f12` | vuelve la red | 400 ms | 0 | 0 |
| Lo que se revisó, `56e2f12` | vuelve la red | 700 ms | 0 | 0 |
| Lo que se revisó, `56e2f12` | una acción propia | 400 ms | 0 | 0 |
| Lo que se revisó, `56e2f12` | una acción propia | 700 ms | 101 | 0 |
| Con la ronda de revisión, `63ab654` | vuelve la red | 400 ms | 0 | 0 |
| Con la ronda de revisión, `63ab654` | vuelve la red | 700 ms | 110 | 0 |
| Con la ronda de revisión, `63ab654` | una acción propia | 400 ms | 0 | 0 |
| Con la ronda de revisión, `63ab654` | una acción propia | 700 ms | 110 | 0 |
| Ahora | vuelve la red | 400 ms | 0 | 0 |
| Ahora | vuelve la red | 700 ms | 110 | 0 |
| Ahora | una acción propia | 400 ms | 0 | 0 |
| Ahora | una acción propia | 700 ms | 110 | 0 |

Por una acción propia ya pasaba con lo que se revisó; al volver la red lo estrena la ronda de revisión. `master` no lo tiene, pero al volver la red hace algo peor: con 700 ms de atraso, en 752 de 3,000 la comanda no se ve ni suena en 2.5 s. **Va en otra tarea:** arreglarlo cambia cuándo se repite, que es parte del texto que aprueba Calvin.

## El mismo hueco le escondía su orden al comensal

Lo encontró la maestra en el paso K de `verificar-personal.mjs` y aquí se repite con [`recarga.mjs`](2026-12-25-version-esperada/recarga.mjs), en Chromium: un comensal pide cuatro platillos, recarga la página y a sus lecturas de la mesa les contesta un worker que procesa cada aviso tarde y que ya había leído la mesa antes. Cada vuelta comprueba que, al recargar, ese worker seguía contestando lo de antes: así fue en las 48.

| Código | Atraso | «Confirmar mi orden» tarda más de 15 s | El peor | Los cuatro platillos tardan más de 15 s | El peor |
|---|---|---|---|---|---|
| `master`, `cb1d1ab` | 0.7 s | 7 de 8 | 25.3 s | 7 de 8 | 25.3 s |
| `master`, `cb1d1ab` | 1.5 s | 8 de 8 | 25.3 s | 8 de 8 | 25.3 s |
| `master`, `cb1d1ab` | 5 s | 8 de 8 | 25.4 s | 8 de 8 | 25.4 s |
| La rama, `fbed9e2` | 0.7 s | 0 de 8 | 0.3 s | 0 de 8 | 0.3 s |
| La rama, `fbed9e2` | 1.5 s | 0 de 8 | 0.3 s | 0 de 8 | 0.3 s |
| La rama, `fbed9e2` | 5 s | 0 de 8 | 0.3 s | 0 de 8 | 0.3 s |

Una de las de `master`: a los 186 ms, 200 sin orden; a los 495 ms, 304; a los 25,188 ms, 200 con 4 platillos. Hasta el latido, la hoja dice «Todavía no has agregado nada», y «no tengo orden» también borra la copia que el teléfono guarda para cuando se recarga (`comensal/orden/useOrden.ts`, AC-10.3). La orden nunca se perdió en el servidor. Ahora la primera lectura ya dice qué versión espera, la que trajo la línea al abrirse, y la contesta la base.

**Con el atraso provocado:** no es una frecuencia de la vida real, y no se sabe si ésta fue la causa del paso K que salió rojo en la corrida 51803657282 de la CI. El guion agrega los platillos por la API desde la página, sin tocar los botones. La prueba de esta secuencia es «pedir y recargar, con las lecturas en el worker atrasado» (`frontend/src/compartido/eventos/dos-workers.test.tsx`).

## Una sala llena

Escenario `sabado`: 1 restaurante, 40 mesas, 3 por mesa, 6 pantallas del personal, 60 s de medida tras 25 s de calentar. «A la base por no traer la versión» son las lecturas que este cambio añade: la copia del worker era vigente y no era la esperada.

| Corrida | Peticiones | Errores | CPU de la API (2 núcleos) | Peor tramo de 5 s | PostgreSQL (1 núcleo) | Lecturas del piso | … a la base por no traer la versión | Lecturas de la mesa | … a la base por no traer la versión | Sentencias SQL |
|---|---|---|---|---|---|---|---|---|---|---|
| Antes | 3,335 | 0 | 31.9 % | 44.8 % | 12.7 % | 1,507 | 0 | 884 | 0 | 19,487 |
| Antes | 3,181 | 0 | 29.2 % | 38.3 % | 11.9 % | 1,448 | 0 | 820 | 0 | 18,164 |
| Después | 3,338 | 1: POST p_ver → 0 | 31.3 % | 41.9 % | 13 % | 1,492 | 6 | 920 | 0 | 19,222 |
| Después | 3,405 | 0 | 29.5 % | 42.1 % | 12.3 % | 1,564 | 4 | 908 | 0 | 19,105 |
| Con la ronda de revisión | 3,151 | 0 | 27.6 % | 37.7 % | 11.2 % | 1,430 | 7 | 788 | 0 | 17,392 |
| Con la ronda de revisión | 3,239 | 0 | 27.9 % | 42.8 % | 10.9 % | 1,441 | 13 | 852 | 0 | 18,329 |
| Servidor nuevo, teléfono de antes | 3,385 | 0 | 31.8 % | 43.5 % | 13.1 % | 1,468 | 0 | 918 | 0 | 20,085 |

En las corridas de «Después», las lecturas que fueron a la base por esto son 10 de 3,056 (0.3 %) del piso y 0 de 1,828 (0 %) de la mesa; con la ronda de revisión, 20 de 2,871 (0.7 %) y 0 de 1,640 (0 %).

Un «→ 0» es una petición sin respuesta; de ésa no quedó el código. Lo más probable es el fallo del robot que sí se comprobó con `corte.mjs`: reutilizar una conexión justo cuando uvicorn la cierra por llevar 5 s quieta. Reutilizándolas, 44 fallos en 24 ráfagas, todos `ECONNRESET` en una conexión reutilizada; con conexiones nuevas, 0 en 24.

**Cuánto tarda otro comensal en ver lo que alguien agregó**, mirando si ya lo tiene en su pantalla y no sólo si leyó:

| Corrida | Cambios vistos | p50 | p95 | p99 | El peor | Sin verse en 60 s |
|---|---|---|---|---|---|---|
| Antes | 474 | 47.1 ms | 259.1 ms | 353.2 ms | 461.6 ms | 0 |
| Antes | 440 | 44.6 ms | 248 ms | 375.1 ms | 459.5 ms | 0 |
| Después | 516 | 43.5 ms | 253.4 ms | 278.8 ms | 404.9 ms | 0 |
| Después | 518 | 42.8 ms | 255.4 ms | 299.9 ms | 341.2 ms | 0 |
| Con la ronda de revisión | 426 | 31.5 ms | 249.5 ms | 289.9 ms | 384.3 ms | 0 |
| Con la ronda de revisión | 474 | 38.2 ms | 242.4 ms | 283.1 ms | 417.8 ms | 0 |
| Servidor nuevo, teléfono de antes | 518 | 43.8 ms | 256.6 ms | 272.7 ms | 325.1 ms | 0 |

## Las mesas y las comandas, de versiones distintas

El personal lee dos rutas, una detrás de otra, y entre las dos el restaurante puede cambiar o contestar otro worker. La misma sala, con el ciclo completo de la mesa (300 s) y 300 s de medida, **sin ningún atraso provocado**. Los `ETag` no dicen cuál de dos versiones es la más vieja: se sabe por la hora en que empezó a leerse la foto de cada respuesta (`X-Carga-Foto`, `pruebas/carga/instrumentada.py`).

| Corrida | Lecturas del piso | De versiones distintas | Las comandas eran las viejas | Las mesas eran las viejas | Sin saber |
|---|---|---|---|---|---|
| Después | 3,437 | 417 de 3,437 (12.1 %) | 0 | 417 | 0 |
| Servidor nuevo, teléfono de antes | 3,391 | 551 de 3,391 (16.2 %) | 0 | 551 | 0 |

**Las comandas eran las viejas en 0 de las 968 que no cuadran.** Sin un worker atrasado, lo que pasa es que el restaurante cambia entre una lectura y la otra: las comandas, que se piden después, ya son las nuevas. El daño que corrige esta tarea es el otro caso, el de las comandas viejas: con las mesas nuevas guardadas, el teléfono de antes no volvía a leer. Aquí sólo apareció al atrasar un worker a propósito (la primera sección); cuántas veces pasa en un restaurante de verdad **no está medido**.

Con las mesas viejas, lo que llega se pinta y suena a la primera, el teléfono no guarda la versión y repite una vez. Aunque las dos lecturas no cuadren nunca, no da vueltas: lo prueba «en una sala que cambia entre lectura y lectura pinta lo que llega, repite una vez y lo deja al latido» (`frontend/src/personal/version-esperada.test.tsx`).

## Un corte masivo

Escenario `lineas`: un `SIGHUP` al maestro de uvicorn reemplaza los dos workers, como un despliegue, y todas las líneas se caen y vuelven con la memoria vacía.

| Corrida | Líneas abiertas | Todas de vuelta | Errores | Lecturas de la mesa | La lectura más lenta | Conexiones tomadas a la vez por un worker | Peor tramo de 5 s de CPU |
|---|---|---|---|---|---|---|---|
| Antes | 242 | 21 s | 0 | 517 | 928 ms | 20 | 56.4 % |
| Después | 242 | 21 s | 0 | 487 | 942.1 ms | 20 | 55.2 % |
| Con la ronda de revisión | 242 | 21 s | 0 | 548 | 755.8 ms | 20 | 59.7 % |

El pool de cada worker admite 20 conexiones (`DB_POOL_SIZE` más `DB_MAX_OVERFLOW`, `app/core/config.py`) y se llena igual antes que después; lo que no pasa es que alguien se quede sin la suya: eso daría 503 a los 5 s (`POOL_TIMEOUT_SEGUNDOS`) y contaría como error.

**Lo peor que se puede pedir de golpe** (`corte.mjs`): 240 comensales en 80 mesas y 12 personas del personal leen en el mismo instante. En el segundo caso esperan una versión que ningún worker tiene, así que toda mesa va a la base; un corte de verdad reparte las vueltas en su ventana de reconexión y no llega aquí.

| Corrida | Caso | Vuelta | Respuestas | p50 | La última | Mesas leídas de la base | Conexiones tomadas a la vez, máximo desde que arrancó |
|---|---|---|---|---|---|---|---|
| Antes | sin decir qué espera | 1 | 264 con 200 | 222 ms | 405 ms | 0 | 12 |
| Antes | sin decir qué espera | 2 | 264 con 200 | 392 ms | 644 ms | 0 | 12 |
| Antes | sin decir qué espera | 3 | 264 con 200 | 134 ms | 269 ms | 0 | 12 |
| Antes | con una versión que nadie tiene | 1 | 264 con 200 | 175 ms | 317 ms | 0 | 12 |
| Antes | con una versión que nadie tiene | 2 | 264 con 200 | 138 ms | 330 ms | 0 | 12 |
| Antes | con una versión que nadie tiene | 3 | 264 con 200 | 111 ms | 592 ms | 0 | 12 |
| Después | sin decir qué espera | 1 | 264 con 200 | 216 ms | 416 ms | 0 | 12 |
| Después | sin decir qué espera | 2 | 264 con 200 | 355 ms | 500 ms | 0 | 12 |
| Después | sin decir qué espera | 3 | 264 con 200 | 149 ms | 271 ms | 0 | 12 |
| Después | con una versión que nadie tiene | 1 | 264 con 200 | 898 ms | 1,376 ms | 141 | 20 |
| Después | con una versión que nadie tiene | 2 | 264 con 200 | 1,063 ms | 1,576 ms | 138 | 20 |
| Después | con una versión que nadie tiene | 3 | 264 con 200 | 842 ms | 2,180 ms | 130 | 20 |
| Después, con un solo worker | sin decir qué espera | 1 | 264 con 200 | 295 ms | 589 ms | 0 | 13 |
| Después, con un solo worker | sin decir qué espera | 2 | 264 con 200 | 555 ms | 832 ms | 0 | 13 |
| Después, con un solo worker | sin decir qué espera | 3 | 264 con 200 | 210 ms | 455 ms | 0 | 13 |
| Después, con un solo worker | con una versión que nadie tiene | 1 | 264 con 200 | 1,554 ms | 2,117 ms | 81 | 20 |
| Después, con un solo worker | con una versión que nadie tiene | 2 | 264 con 200 | 1,353 ms | 1,889 ms | 84 | 20 |
| Después, con un solo worker | con una versión que nadie tiene | 3 | 264 con 200 | 1,347 ms | 1,884 ms | 80 | 20 |

**Un solo worker y un aviso a mitad** ([`pruebas/carga/rafaga.py`](../../../pruebas/carga/rafaga.py), la receta de T-4.30 para agotar el pool): 40 `GET /op/mesas` a la vez en un restaurante y 8 en el de al lado, 16 vueltas.

| Corrida | Caso | Restaurante | Respuestas | p50 | p95 | La peor |
|---|---|---|---|---|---|---|
| Antes | sin decir qué espera | el de la ráfaga | 640 con 200 | 322.6 ms | 588.6 ms | 681.3 ms |
| Antes | sin decir qué espera | el de al lado | 128 con 200 | 328.7 ms | 595.2 ms | 665.6 ms |
| Antes | con una versión que nadie tiene | el de la ráfaga | 640 con 200 | 318.9 ms | 651.4 ms | 707.6 ms |
| Antes | con una versión que nadie tiene | el de al lado | 128 con 200 | 332.7 ms | 679.5 ms | 691.8 ms |
| Después | sin decir qué espera | el de la ráfaga | 640 con 200 | 295.3 ms | 529.2 ms | 579.8 ms |
| Después | sin decir qué espera | el de al lado | 128 con 200 | 300.4 ms | 573.2 ms | 590.1 ms |
| Después | con una versión que nadie tiene | el de la ráfaga | 640 con 200 | 382.8 ms | 602.9 ms | 687.1 ms |
| Después | con una versión que nadie tiene | el de al lado | 128 con 200 | 397.2 ms | 762.8 ms | 767.3 ms |

## Un cliente en bucle

`bucle.mjs`: una persona pide `GET /op/mesas` 20 veces por segundo durante 12 s.

| Corrida | Caso | Respuestas | p50 | p95 | CPU de la API por petición | Fotos leídas de la base |
|---|---|---|---|---|---|---|
| Antes | sin decir qué espera | 240 con 304 | 10.4 ms | 12.7 ms | 7.9 ms | 1 |
| Antes | con la versión que ya hay | 240 con 304 | 10.1 ms | 11.7 ms | 7.9 ms | 0 |
| Antes | con una versión inventada cada vez | 240 con 304 | 10.2 ms | 12.7 ms | 7.9 ms | 0 |
| Después | sin decir qué espera | 240 con 304 | 10.4 ms | 13.7 ms | 7.9 ms | 1 |
| Después | con la versión que ya hay | 240 con 304 | 10.1 ms | 12.8 ms | 7.9 ms | 0 |
| Después | con una versión inventada cada vez | 240 con 304 | 10.5 ms | 23.8 ms | 10 ms | 74 |

Inventar versiones no da una lectura de la base por petición: una foto que empezó a leerse hace menos de 0.25 s sirve para todas (`PUERTA_VERSION_S`).

## Mutación → prueba que cae

Cada una cambia una línea del código, corre las pruebas de alrededor y la restaura. 92 en total, y todas caen; se nombra una de las que caen.

| Lado | Mutación | Caen | Una de ellas |
|---|---|---|---|
| teléfono | sin tope: repite mientras no coincida | 11 | con un servidor de antes, que no dice de qué versión son las comandas, repite una vez por aviso y ni una más |
| teléfono | sin azar | 2 | con azar 0.5 repite a los 375 ms: ni antes de 300 ni todos a la vez |
| teléfono | «otra vez» gasta la repetición | 1 | «otra vez» no gasta la repetición: la lectura de verdad todavía puede repetirse |
| teléfono | «otra vez» pierde la versión | 1 | «otra vez» no gasta la repetición: la lectura de verdad todavía puede repetirse |
| teléfono | un cambio más nuevo no quita la repetición | 2 | si es lo último que se anunció, o el aviso de esa versión llega enseguida, no se lee de más |
| teléfono | la repetición vieja ocupa el sitio de la nueva | 1 | la repetición de la versión vieja no ocupa el sitio de la nueva que trajo un latido con una lectura en vuelo |
| teléfono | con lectura en vuelo se queda la versión vieja | 2 | la repetición de la versión vieja no ocupa el sitio de la nueva que trajo un cambio con una lectura en vuelo |
| teléfono | la lectura no dice qué espera | 38 | si caen en él las dos lecturas, la comanda se ve y suena en menos de medio segundo |
| teléfono | tras un fallo se pierde la versión | 1 | si la lectura falla, la que la reintenta sigue esperando la misma versión |
| teléfono | pintada no avisa al canal | 7 | si trajo algo de antes de lo último que anunció la línea, el canal la repite sola |
| teléfono | pintada no repite | 5 | si trajo algo de antes de lo último que anunció la línea, el canal la repite sola |
| teléfono | comandas sin versión esperada | 8 | si caen en él sólo las comandas, la comanda se ve y suena en menos de medio segundo |
| teléfono | comandas esperan la anunciada y no la de mesas | 1 | las comandas esperan la versión que trajeron las mesas, no la que anunció la línea |
| teléfono | no se comprueba que cuadren | 9 | con un servidor de antes, que no dice de qué versión son las comandas, repite una vez por aviso y ni una más |
| teléfono | cuadran con W/ en crudo | 1 | el borde debilita el ETag de las mesas y no la versión de las comandas: siguen siendo la misma |
| teléfono | se comparte la lectura que no traía la versión | 1 | un aviso que llega con esa lectura en vuelo hace la suya: no gasta la repetición en una que no lo esperaba |
| teléfono | recargar no dice qué espera | 2 | no pinta algo más viejo que lo que ya se ve, aunque lo conteste el worker atrasado |
| teléfono | recargar no avisa al canal | 2 | si aun así las comandas las contestó una copia de hace un instante, se repite sola |
| teléfono | releer no dice qué espera | 1 | dice con qué versión se quedó la pantalla: un worker atrasado no contesta con una más vieja |
| teléfono | releer no avisa al canal | 1 | si trajo algo de antes de lo último que anunció la línea, el canal la repite sola |
| teléfono | el comensal no manda la esperada | 6 | quien se sienta se ve aunque conteste el otro worker, atrasado, con una copia que leyó hace rato |
| teléfono | http no manda la cabecera | 4 | si caen en él las dos lecturas, la comanda se ve y suena en menos de medio segundo |
| teléfono | el panel no pasa la esperada | 3 | si caen en él las dos lecturas, la comanda se ve y suena en menos de medio segundo |
| teléfono | la espera mínima no pasa de la puerta | 1 | tests/unit/test_version_esperada.py::test_el_telefono_espera_para_repetir_mas_que_la_puerta_del_servidor |
| teléfono | al apagar no se quita la repetición | 3 | con la página oculta no repite |
| teléfono | se lee con la página oculta o tras detener | 1 | el retroceso entre intentos y la espera del corte masivo no abren nada con la página oculta (c) |
| teléfono | no pinta ni suena si las mesas y las comandas no cuadran | 4 | en una sala que cambia entre lectura y lectura pinta lo que llega, repite una vez y lo deja al latido |
| teléfono | el latido con otra versión no lee | 8 | la lectura de un aviso dice qué versión espera, y su repetición también; la de volver, la que se ve; las demás, ninguna |
| teléfono | A1: la versión de la última respuesta, no de la suya | 1 | la hora y la versión son las de su propia respuesta, aunque otra petición conteste mientras baja el cuerpo |
| teléfono | A1: la hora de la última respuesta, no de la suya | 1 | la hora y la versión son las de su propia respuesta, aunque otra petición conteste mientras baja el cuerpo |
| teléfono | A2: se compara con lo que se anunció al pedirla | 9 | si la lectura del canal contesta después con algo más viejo, lo último que anunció la línea se vuelve a pedir |
| teléfono | A2: sólo con lo último que dijo la línea | 1 | si la línea se corta con la lectura en vuelo, cuenta lo que se anunció al pedirla |
| teléfono | A2: la repetición de una versión gasta la de la siguiente | 2 | un hola con la versión propia no la quita: puede ser de un worker atrasado |
| teléfono | lo que dijo una línea cerrada sigue contando | 3 | con la página oculta no deja nada programado: al volver se lee de todos modos |
| teléfono | lo de antes del cierre programado sigue contando | 1 | tampoco lo de la línea de antes del cierre programado, mientras el navegador reconecta |
| teléfono | A3: la de volver no dice qué versión se ve | 13 | la lectura de un aviso dice qué versión espera, y su repetición también; la de volver, la que se ve; las demás, ninguna |
| teléfono | la de volver en cola pierde que es de vuelta | 1 | aunque tenga que esperar a la que ya volaba |
| teléfono | la de volver que falla pierde que es de vuelta | 1 | aunque falle y se reintente |
| teléfono | «otra vez» pierde que es de vuelta | 1 | aunque haya que pedirla otra vez |
| teléfono | tras `reemplazada`, la de volver no dice qué se ve | 1 | y también con la línea reemplazada por otra pestaña |
| teléfono | A4: sin versión cuenta como que cuadra | 3 | con un servidor de antes, que no dice de qué versión son las comandas, repite una vez por aviso y ni una más |
| teléfono | una versión que vuelve no estrena su repetición | 1 | una versión que vuelve (algo que se puso y se quitó) estrena su repetición con el aviso |
| teléfono | un hola nuevo no estrena la repetición | 1 | una versión que ya gastó su repetición la estrena con una línea nueva que dice la misma |
| teléfono | volver no estrena la repetición | 1 | una versión que ya gastó su repetición la estrena con volver a la red |
| teléfono | lo que pinta la pantalla no estrena la repetición | 1 | lo que la pantalla leyó por su cuenta, si es más viejo que lo anunciado, se repite una vez |
| teléfono | el hola tras un fallo no cuenta como anuncio | 1 | el hola que llega con una lectura fallida pendiente también es lo último que dijo la línea |
| teléfono | B1: la que esperaba su turno sale con la página oculta | 1 | si se oculta con una lectura de la pantalla en vuelo y un aviso esperando su turno, no sale ninguna más |
| teléfono | la vuelta no comparte la que ya volaba | 1 | si la pantalla ya estaba releyendo por su cuenta, la vuelta de la red comparte esa lectura |
| teléfono | B4: el PIN en la marca | 1 | un PIN equivocado da un mensaje uniforme y se borra; el correcto lleva a las mesas, sin guardar el PIN |
| teléfono | B4: el PIN en otra clave de localStorage | 1 | un PIN equivocado da un mensaje uniforme y se borra; el correcto lleva a las mesas, sin guardar el PIN |
| teléfono | B4: el PIN en sessionStorage | 1 | un PIN equivocado da un mensaje uniforme y se borra; el correcto lleva a las mesas, sin guardar el PIN |
| teléfono | B4: el PIN como si fuera la hora | 63 | una llamada que llega entre la lectura de las comandas y la de las mesas sale con el cambio de su versión |
| teléfono | C5: un hola con la versión propia quita la repetición | 1 | un hola con la versión propia no la quita: puede ser de un worker atrasado |
| teléfono | C5: una lectura de vuelta quita la repetición | 1 | tampoco la quita una lectura de vuelta que falla |
| teléfono | C5: tras un 429 se relanza sin esperar | 1 | si a la lectura de la pantalla le contestan que espere, el aviso que la esperaba no pide otra antes de tiempo |
| teléfono | C5: las comandas del panel pierden su versión | 1 | las comandas dicen de qué versión de las mesas son, con cambios y sin ellos |
| teléfono | una mesa a medias manda el ETag de antes | 3 | la mesa de quien pide, con 0 ms de atraso: nada se queda viejo |
| teléfono | una mesa a medias se queda así aunque llegue entera | 1 | con una mesa de una versión y mi orden de otra a la vista, se pide entera: un 304 las dejaría así para siempre |
| teléfono | un 304 tardío dice que se ve lo que se mandó | 1 | un 304 que llega tarde habla de lo que se mandó, no de lo que se pintó mientras volaba |
| teléfono | el piso manda la versión de cuando llegó el aviso | 1 | es la versión que se ve al salir la petición, no la de cuando llegó el aviso: si el piso vuelve a como estaba, se repinta |
| servidor | sin puerta: toda copia que no es la esperada va a la base | 18 | test_la_repeticion_trae_lo_anunciado_con_dos_relojes_distintos[iguales] |
| servidor | la versión esperada no se mira | 28 | test_la_repeticion_trae_lo_anunciado_con_dos_relojes_distintos[iguales] |
| servidor | puerta de 0.35 s, mayor que la espera del teléfono | 11 | test_el_telefono_espera_para_repetir_mas_que_la_puerta_del_servidor |
| servidor | puerta por la hora de guardar y no de empezar | 1 | test_una_lectura_en_curso_demasiado_vieja_se_espera_y_despues_se_hace_una_sola |
| servidor | la espera ajena no mira la versión | 1 | test_una_lectura_en_curso_demasiado_vieja_se_espera_y_despues_se_hace_una_sola |
| servidor | leer por la versión invalida la memoria | 3 | test_todos_los_que_esperan_la_misma_version_comparten_una_lectura |
| servidor | una foto vieja pisa a la más nueva | 1 | test_la_lectura_que_empezo_antes_y_termina_al_final_no_pisa_a_la_mas_nueva |
| servidor | se anuncia antes de tener conexión | 2 | test_quien_espera_el_pool_no_se_anuncia_y_no_hace_esperar_a_quien_ya_tiene_conexion |
| servidor | rechaza con la copia de la memoria | 9 | test_sus_comandas_dicen_de_que_version_son_aunque_la_copia_de_este_worker_no_lo_tenga |
| servidor | una copia que rechaza cuenta como al día | 1 | test_sus_comandas_dicen_de_que_version_son_aunque_la_copia_de_este_worker_no_lo_tenga |
| servidor | comandas no miran la esperada | 9 | test_si_la_copia_no_trae_la_version_anunciada_se_lee_la_base[/api/v1/op/comandas] |
| servidor | comandas no dicen su versión | 17 | test_si_la_copia_no_trae_la_version_anunciada_se_lee_la_base[/api/v1/op/comandas] |
| servidor | comandas repiten la esperada en vez de la suya | 9 | test_la_puerta_cuenta_desde_que_empezo_a_leerse_la_copia[/api/v1/op/comandas] |
| servidor | comparar con W/ | 4 | test_la_copia_que_ya_es_la_esperada_no_se_vuelve_a_leer[W/-/api/v1/op/mesas] |
| servidor | cabecera sin comprobar la forma | 17 | test_lo_que_no_tiene_forma_de_version_cuenta_como_si_no_viniera[] |
| servidor | cabecera con match en vez de fullmatch | 2 | test_lo_que_no_tiene_forma_de_version_cuenta_como_si_no_viniera["abc", |
| servidor | el piso no pasa la esperada | 4 | test_si_la_copia_no_trae_la_version_anunciada_se_lee_la_base[/api/v1/op/mesas] |
| servidor | el comensal no mira la esperada | 4 | test_si_la_copia_no_trae_la_version_anunciada_se_lee_la_base[/api/v1/p/sesion] |
| servidor | no reintenta la lectura del reparto que falló | 6 | test_si_la_lectura_del_aviso_falla_una_vez_el_cambio_sale_igual |
| servidor | la reintenta sin fin | 2 | test_si_la_lectura_del_aviso_falla_siempre_hay_un_solo_reintento |
| servidor | el aviso que llega durante la lectura fallida no estrena su reintento | 1 | test_el_aviso_que_llega_durante_otra_lectura_estrena_su_reintento[la-primera] |
| servidor | el aviso que llega durante un reintento fallido se pierde | 1 | test_el_aviso_que_llega_durante_otra_lectura_estrena_su_reintento[el-reintento-fallido] |
| servidor | una lectura buena no olvida el fallo anterior | 1 | test_el_aviso_que_llega_durante_otra_lectura_estrena_su_reintento[el-reintento-bueno] |
| servidor | C1: la copia de la mesa lleva la hora de guardarla | 2 | test_la_copia_de_la_mesa_lleva_la_hora_en_que_empezo_a_leerse |
| servidor | C3: unas comandas que no conocen a quien pide dan 500 | 2 | test_unas_comandas_de_una_copia_que_no_lo_conoce_no_dicen_version |
| servidor | C3: y dicen la versión que les pidieron | 2 | test_unas_comandas_sin_foto_no_dicen_la_version_de_nadie |
| servidor | C5: una versión de 64 caracteres no cabe | 1 | test_una_version_con_forma_de_etag_se_usa |
| servidor | C5: una versión con guion o guion bajo no vale | 1 | test_una_version_con_forma_de_etag_se_usa |
| servidor | C5: una versión con mayúsculas no vale | 1 | test_una_version_con_forma_de_etag_se_usa |
| servidor | C6: el servidor simulado, con otra puerta | 1 | test_los_servidores_simulados_del_telefono_tienen_la_misma_puerta |
| servidor | C6: el servidor simulado reparte a otro ritmo | 1 | test_los_servidores_simulados_del_telefono_tienen_la_misma_puerta |
| servidor | B3: la foto de otra clave sirve a quien esperaba | 2 | test_una_lectura_ajena_que_trae_la_foto_de_otro_no_sirve |

## Cómo se repite

La base se siembra con `scripts/sembrar_carga.py` y la API se arranca con `pruebas/carga/instrumentada.py` (skill `/carga`). El manifiesto lleva credenciales de prueba y no se guarda aquí. Para el «antes», la API sale de un `git worktree` en `0bdb8b5` (`CARGA_RAIZ`) y los robots de `lib/` son los de ese commit con la medida por contenido añadida. El teléfono de antes contra el servidor nuevo es `CARGA_TELEFONO_DE_ANTES=1`.

La recarga del comensal prepara su propio servidor: `node recarga.mjs <salida.jsonl>` mide este árbol y `node recarga.mjs <salida.jsonl> <otra copia>`, el servidor y el teléfono de otra copia del repositorio con su `frontend/dist` construido.
