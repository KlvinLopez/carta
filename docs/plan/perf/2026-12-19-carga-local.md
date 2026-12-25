# Carga local y ajuste (T-4.4)

**Fecha:** 19 de diciembre de 2026 · **Tarea:** T-4.4 · **Datos:** [`2026-12-19-carga-local-datos.jsonl`](2026-12-19-carga-local-datos.jsonl) (una línea JSON por corrida, salida tal cual de los generadores) · **Este informe lo escribe** [`pruebas/carga/informe.mjs`](../../../pruebas/carga/informe.mjs) **con esos datos: ninguna cifra está escrita a mano.**

**Dónde se midió** [medida local]: el contenedor de la sesión, con 4 núcleos (Intel(R) Xeon(R) Processor @ 2.30GHz) y 15.7 GB; la API con `uvicorn --workers 2` fijada a los núcleos 0 y 1 (`taskset`), el generador en el núcleo 2 y PostgreSQL 16.15 (Ubuntu 16.15-0ubuntu0.24.04.1) local sin fijar. **Sin Cloudflare ni Railway:** las cifras de red, del borde y de la regla de tasa por IP son las del origen; lo de staging queda en «Lo que falta en staging». **Antes** = el commit base `6157c56` (rama `master` más la nota de lanzamiento); **después** = la rama `agente/T-4.4-carga-y-ajuste` con los ajustes de este informe. Los ajustes 5 y 6 sólo actúan en una reconexión masiva y seguro los tienen las corridas de la cola de los ajustes (desde las 22:43 UTC: `lineas-5000-sin-personal`, `barrido-15`, `sensibilidad-20-llegada-repartida`, `despliegue-2000`, `mixto-5x40`); ninguna corrida tiene el 8, que sólo cambia el plan de una sentencia (lo mide `explicar.py`, «Consultas críticas»). Las corridas de restaurantes de 40 mesas que pidió la decisión B19 corren aparte, sobre el commit `e37148a` (la ronda 1 de revisión, con su regla de «sólo una foto recién leída rechaza»), desde las 01:40 UTC del 20. Base: `carta_carga_t44`, sembrada con [`scripts/sembrar_carga.py`](../../../scripts/sembrar_carga.py).

**Generadores:** [`pruebas/carga/carga.mjs`](../../../pruebas/carga/carga.mjs) (robots que hacen lo que hace la app: el personal con aparato autorizado y PIN da la llave, los comensales entran con ella, piden, confirman, cierran su cuenta; las pantallas leen con su ETag en cada aviso de su línea como `canal.ts`), [`pruebas/carga/explicar.py`](../../../pruebas/carga/explicar.py) (`EXPLAIN ANALYZE` del SQL que emiten las rutas calientes) y [`pruebas/carga/avalancha.py`](../../../pruebas/carga/avalancha.py) (la avalancha de avisos con el `Canal` real). k6 no corre en la sesión de nube y no tiene SSE (04 §11, fila de T-4.4): el generador en Node lo sustituye.

## Resultado

- **El umbral del «sábado de quincena» con 2 workers (registro B11): 15 restaurantes Chef al tope** (270 comensales con la app abierta y 45 pantallas del personal), con todos los SLO de 02 §10.2 en verde y la CPU en 22.1 % de los 2 núcleos. Con 20 ya no cumple (304 p95), con la CPU media en 30.2 % y el peor tramo de 5 s en 83 %: **lo que manda es la ráfaga de la sala entera en la misma fase, no la media**. Sustituye la cifra del modelo de noviembre (148 restaurantes gratuitos típicos), que nunca se midió. Es **local** (sin la red ni el reparto de Railway): la confirma la corrida de staging.
- **Restaurantes de 40 mesas** (el mixto realista de 02 §10.3: 6 pantallas del personal cada uno, 3 comensales por mesa, ciclo de 25 min y la sala entera en la misma fase; la serie 1, 2, 3… la pidió la decisión B19 de Calvin [documento: registro de decisiones, B19]): **2 restaurantes de 40 mesas a la vez cumplen todos los SLO de 02 §10.2**; con 3 ya no. Las corridas, de menos a más: con 1 a la vez (120 comensales, 6 pantallas) **cumple**, con la CPU en 8.1 % (pico 23 %) y el cambio visible p95 en 249 ms el comensal y 489 ms el piso; con 2 a la vez (240 comensales, 12 pantallas) **cumple**, con la CPU en 16.4 % (pico 45 %) y el cambio visible p95 en 310 ms el comensal y 504 ms el piso; con 3 a la vez (360 comensales, 18 pantallas) **no cumple** (304 p95), con la CPU en 24.3 % (pico 71 %) y el cambio visible p95 en 313 ms el comensal y 554 ms el piso; con 5 a la vez (de la cola de los ajustes, antes de la ronda 1) (600 comensales, 30 pantallas) **no cumple** (304 p95, 304 p99, lecturas p95, lecturas p99, escrituras p95, escrituras p99, visible piso), con la CPU en 42.8 % (pico 97 %) y el cambio visible p95 en 549 ms el comensal y 1.57 s el piso; con 10 a la vez (de la cola de los ajustes, antes de la ronda 1) (1,200 comensales, 60 pantallas) **no cumple** (304 p95, 304 p99, lecturas p95, lecturas p99, escrituras p95, escrituras p99, visible comensal, visible piso, CPU), con la CPU en 74.7 % (pico 99 %) y el cambio visible p95 en 6.43 s el comensal y 9.82 s el piso. Lo que manda es la foto del piso, que cada escritura de un comensal obliga a rearmar y que crece con las mesas («Palancas que quedan», 1).
- **Con la foto del piso en una lectura por restaurante (T-4.30)**, medido en la máquina de esa tarea, no en la de la serie de B19 (sección «La foto del piso en una lectura por restaurante»): antes, ninguno de 40 mesas (con 1: 304 p95, lecturas p95); **después, 1 restaurante de 40 mesas (con 2 ya no: 304 p95)**. No pasa de 2: lo que lo frena, en esa sección. **El límite oficial sigue en 2 restaurantes de 40 mesas** (el de la serie de B19, arriba), y la tarjeta B19 vuelve a Calvin con estas cifras.
- **Con el código del 24 de diciembre** (sección «40 mesas con el código del 24 de diciembre»): 4 restaurantes de 40 mesas (ninguna falló), en otro contenedor. El límite que cuenta para vender sigue en 2 [documento: registro B19] hasta medirlo en staging.
- **Restaurante Chef al tope** [documento: decisión de Calvin del 21 de noviembre, 04 §11]: 6 mesas, el dueño y 3 meseros (3 pantallas del personal con su línea), 50 platillos. **Sábado de quincena** [supuesto, cota alta]: todas las mesas ocupadas a la vez y sin descanso entre grupos, 3 comensales por mesa (el máximo del perfil «chico» del simulador de uso: 1.8–2.3–3.0 personas por mesa, `docs/research/2026-11-13-simulador-de-uso.py`), todos con la app abierta, y el ciclo de la mesa comprimido a 15 min (de la llave a la mesa limpia; el simulador da 20–35 min para un chico) para que la fase de armado dé ≈ 3 escrituras por minuto por mesa, el pico de «toda la sala armando a la vez» del ADR-018. Todas las mesas empiezan en el primer minuto (la sala entera en la misma fase) y la ventana de medición es un ciclo entero (15 min, después del calentamiento): cada punto pasa por el armado, la comanda, el cobro y la mesa limpia de todas las mesas a la vez. El barrido sube desde 20 mientras cumple y, si 20 no cumple, baja (15, 10, 5) hasta el primero que cumple.

## La foto del piso en una lectura por restaurante (T-4.30)

**Fecha:** 22 de diciembre de 2026 · **Tarea:** T-4.30 · los mismos datos y el mismo generador que el resto del informe.

**Qué cambió** (decisión B19 de Calvin, palanca b de «Palancas que quedan»; código en `app/services/comanda.py`): la foto del piso ya no lee mesa por mesa, sino con una sentencia por tabla para todo el restaurante (las mesas con su sesión viva, su última comanda y quién la marcó; los comensales con su orden; las llamadas; las llaves en curso; las dudas), y de la misma lectura salen las comandas pendientes de `GET /op/comandas`, que se arman a lo sumo una vez por foto. En cada worker, una lectura en curso sirve a las peticiones del mismo restaurante que llegan mientras se hace, **sólo si su generación es la que ven al llegar** (ningún aviso ni escritura llegó a ese worker desde que la lectura tomó la suya); la generación se sigue tomando antes de leer y una foto que se esperó no rechaza a nadie (quien no pasa con ella, relee). Desde la ronda 1 de revisión, **quien va a leer consigue antes su conexión del pool y sólo después se anuncia** (vuelve a mirar la memoria y la lectura en curso tras la cola), así que nadie espera a quien espera el pool; la espera tiene un plazo de 2 s [supuesto] y quien vence ocupa el sitio de la lectura colgada; sólo se comparte con la escucha de avisos sana, y si la lectura esperada falla, una sola lectura más sirve a todos los que esperaban. Sin migración ni disparador nuevo. El cuerpo, el `ETag` y la versión de cada lectura del piso son los de antes: los compara `tests/integration/test_foto_del_piso_igual.py` contra el código del commit base, sobre la semilla y sobre un restaurante de 40 mesas con todas las fases.

**Dónde se midió** [medida local]: el contenedor de esta sesión, con 4 núcleos (Intel(R) Xeon(R) Processor @ 2.10GHz) y 15.7 GB, PostgreSQL 16.16 (Ubuntu 16.16-0ubuntu0.24.04.1), con la misma disposición que el resto del informe (2 workers en los núcleos 0 y 1, el generador en el 2) y la base `carta_carga_t430`. El «antes» es `45dc905`, `master` sin T-4.30 (desde las 14:16 UTC), y el «después», `b9ec731`, la rama de T-4.30 con la ronda 1 de revisión y ese mismo `master` (desde las 15:37 UTC), los dos en la misma sesión y con los mismos parámetros que la serie de B19. La serie de B19 de arriba se midió en otra máquina (Intel(R) Xeon(R) Processor @ 2.30GHz), así que esta sección compara el «después» con el «antes» de esta máquina, no con aquélla. **El «antes» de esta máquina no reproduce el umbral de B19** (allá, 2 restaurantes de 40 mesas; aquí, ninguno de 40 mesas (con 1: 304 p95, lecturas p95)): esta máquina es más lenta con la misma carga, y el umbral de T-4.30 se lee contra el «antes» de aquí. No cuentan, y están en «Corridas que están en los datos y no cuentan»: una primera cola del «antes» que corrió junto a la suite; el «antes» de la primera medición, con el commit base `c873060`, anterior a T-4.28 y T-4.29; el «después» de la primera versión (`9efe5dd`), con la lectura compartida que podía agotar el pool (ronda 1 de revisión, punto 1).

**Sentencias por petición** (`explicar.py --fase`, una petición de cada ruta con la memoria del piso vacía antes de cada una, sobre la misma base de 11 restaurantes y 380 mesas; cuenta también las de la autenticación del aparato y de la persona). «En la base» es la suma de la planeación y la ejecución de cada sentencia distinta según `EXPLAIN ANALYZE` (que planea cada vez; la API reutiliza la sentencia preparada), sin la ida y vuelta de cada una:

| Ruta | Sentencias antes | Sentencias después | En la base antes | En la base después |
|---|---|---|---|---|
| `POST /op/mesas/{id}/dar-entrada` | 12 (12 distintas) | 12 (12 distintas) | 2.1 ms | 1.9 ms |
| `GET /op/mesas` | 26 (25 distintas) | 15 (15 distintas) | 5.3 ms | 5.7 ms |
| `GET /op/comandas` | 9 (8 distintas) | 15 (15 distintas) | 2.5 ms | 4.6 ms |
| `GET /op/mesas + GET /op/comandas` | 35 (31 distintas) | 17 (15 distintas) | 7.0 ms | 4.4 ms |
| `GET /op/comandas?estado=servida` | 10 (10 distintas) | 9 (9 distintas) | 8.2 ms | 6.9 ms |
| `GET /op/mesas/{id}` | 32 (27 distintas) | 26 (22 distintas) | 5.8 ms | 6.2 ms |
| `POST /op/comandas/{id}/atender` | 14 (14 distintas) | 13 (13 distintas) | 2.2 ms | 2.9 ms |
| `POST /op/comandas/{id}/servir` | 15 (15 distintas) | 14 (14 distintas) | 2.9 ms | 3.6 ms |
| `GET /op/mesas (40 mesas)` | 23 (22 distintas) | 14 (14 distintas) | 5.0 ms | 3.5 ms |

`GET /op/comandas` sola, con la memoria vacía, lee ahora la foto entera (y la deja en la memoria para `GET /op/mesas`): por eso sube sola y baja la vuelta de la pantalla, que lee las dos rutas tras cada aviso. Las demás rutas calientes no cambian de número. La más lenta de todas: 2.6 ms antes y 2.7 ms después (límite 20 ms). Ninguna sentencia nueva se queda sin un índice que la sirva con `enable_seqscan = off`: **no hace falta un índice**.

**El costo de `GET /op/mesas` con la memoria fría** (`costo-40`: un restaurante con 40 mesas vivas de 3 comensales, 300 peticiones por sonda con 4 a la vez; las frías, 150 en serie, cada una tras un `NOTIFY` del restaurante como el que deja cualquier escritura; la CPU es la de los dos workers entre las peticiones de la sonda):

| Sonda | Antes p50 / p95 / p99 | Después p50 / p95 / p99 | SQL por petición antes | Después | CPU por petición antes | Después |
|---|---|---|---|---|---|---|
| `GET /op/mesas` (304) tras un aviso que invalida la foto | 64 ms / 74 ms / 285 ms | 38 ms / 43 ms / 46 ms | 27.3 | 15.6 | 57 ms | 33 ms |
| la vuelta de la pantalla tras un aviso: `GET /op/mesas` y `GET /op/comandas` | 84 ms / 93 ms / 305 ms | 50 ms / 57 ms / 229 ms | 37.1 | 17.9 | 71 ms | 45 ms |
| `GET /op/mesas` (304) con la foto en la memoria | 10 ms / 17 ms / 148 ms | 8.4 ms / 14 ms / 41 ms | 2.6 | 2.1 | 6.8 ms | 4.3 ms |
| `GET /op/comandas` (304) con la foto en la memoria | 39 ms / 58 ms / 275 ms | 9.0 ms / 46 ms / 52 ms | 9.1 | 2.6 | 20 ms | 5.7 ms |

**De dónde salen las comandas y las fotos** (contadores de cada worker durante la ventana de medición del mixto de 3 restaurantes de 40 mesas, [`pruebas/carga/instrumentada.py`](../../../pruebas/carga/instrumentada.py); «en la base» = corrió alguna sentencia):

| | Antes | Después |
|---|---|---|
| `GET /op/comandas` atendidas | 20,065 | 21,600 |
| … de la memoria del worker | 6,856 | 21,089 |
| … armadas en la base | 13,213 | 508 |
| … … porque la foto estaba en la memoria, sin sus comandas | 9,829 | 0 |
| … … porque no había foto y otra petición la estaba leyendo con otra generación | 0 | 15 |
| … … porque no había foto: un aviso la acababa de invalidar | 3,052 | 415 |
| … … porque no había foto: una escritura en ese worker la acababa de invalidar | 293 | 72 |
| … … porque no había foto: había vencido | 39 | 6 |
| Sentencias de las armadas en la base (después, con las de la foto que leyeron) | 42,836 | 6,157 |
| `GET /op/mesas` atendidas | 20,065 | 21,602 |
| Fotos del piso leídas en la base (todas las rutas y la línea) | 14,269 | 8,061 |
| … para las líneas (fuera de toda petición) | 5,666 | 6,048 |
| Fotos que esperaron una lectura en curso | 0 | 4,484 |
| Fotos descartadas porque un aviso llegó a mitad de la lectura | 4,234 | 755 |
| Sentencias SQL de la línea (fuera de toda petición) | 182,139 | 128,962 |
| Sentencias SQL de `GET /op/mesas` y `GET /op/comandas` | 322,383 | 110,921 |

Antes, cada foto nueva llegaba sin comandas y el primer `GET /op/comandas` de cada worker las volvía a armar con sus propias consultas; sin foto en la memoria (un aviso o una escritura la acababa de invalidar) se armaban en cada petición y no se guardaban. Después, las comandas salen de la foto sin sentencias propias, y sin foto en la memoria la petición lee la foto, o espera la que ya se está leyendo.

**El umbral de 40 mesas, antes y después** (el mixto de 02 §10.3 con los parámetros de B19: 6 pantallas del personal por restaurante, 3 comensales por mesa, ciclo de 25 min, la sala entera en la misma fase; de 1 en 1, y el umbral es el último que cumple antes del primero que no; las de 1, 2, 3 se corrieron en los dos códigos (la ronda 1 de revisión pidió las tres) y las que siguen al primer fallo sirven para comparar, no para el umbral):

| Restaurantes de 40 mesas | Antes | Después |
|---|---|---|
| 1 | **no** (304 p95, lecturas p95); 304 p95 38 ms, lectura p95 160 ms, CPU 12.8 % (pico 41 %), visible p95 568 ms el piso | **cumple**; 304 p95 27 ms, lectura p95 48 ms, CPU 8.7 % (pico 25 %), visible p95 494 ms el piso |
| 2 | **no** (304 p95, 304 p99, lecturas p95, lecturas p99); 304 p95 61 ms, lectura p95 249 ms, CPU 26.8 % (pico 83 %), visible p95 766 ms el piso | **no** (304 p95); 304 p95 31 ms, lectura p95 55 ms, CPU 17.6 % (pico 59 %), visible p95 496 ms el piso |
| 3 | **no** (304 p95, 304 p99, lecturas p95, lecturas p99, escrituras p95, escrituras p99, visible piso); 304 p95 179 ms, lectura p95 572 ms, CPU 40.9 % (pico 96 %), visible p95 2.01 s el piso | **no** (304 p95); 304 p95 36 ms, lectura p95 64 ms, CPU 24.9 % (pico 64 %), visible p95 501 ms el piso |

**Umbral en esta máquina:** antes, ninguno de 40 mesas (con 1: 304 p95, lecturas p95); después, **1 restaurante de 40 mesas (con 2 ya no: 304 p95)**.

**Qué frena el «después»** (t430-despues-mixto-2x40, el primero que no cumple): `GET op_comandas` con 12,496 respuestas 304 y p95 38 ms (p50 14 ms); `GET p_menu` con 7,328 respuestas 304 y p95 5.3 ms (p50 2.2 ms); `GET op_mesas` con 1,007 respuestas 304 y p95 31 ms (p50 13 ms); `GET p_sesion` con 386 respuestas 304 y p95 22 ms (p50 2.3 ms); CPU media 17.6 % y pico de 5 s 59 %. De sus 14,217 `GET /op/comandas`, 13,905 salieron de la memoria del worker sin ninguna sentencia de las comandas: el 304 ya no espera a la base, sino su turno en el worker. Cada aviso hace que las 6 pantallas de cada restaurante lean `GET /op/mesas` y `GET /op/comandas` a la vez, y un 304 de la memoria cuesta 5.7 ms de CPU de los workers en esta máquina (sonda `op_comandas_304` de `t430-despues-costo-40`; en la máquina de la serie de B19, 2.7 ms con 50 mesas, `costo-50-despues`): la última lectura de la ráfaga espera a las de antes. Lo que queda está en «Palancas que quedan», 1 y 2.

**La ráfaga con un aviso a mitad** ([`pruebas/carga/rafaga.py`](../../../pruebas/carga/rafaga.py), ronda 1 de revisión, punto 1): una API con **un** worker en un núcleo y el pool de la aplicación (10 + 10 conexiones, plazo de 5 s), 6 líneas `/op/eventos` abiertas en cada uno de dos restaurantes de 40 mesas; en cada una de 16 vueltas, 40 `GET /op/mesas` a la vez al restaurante objetivo y 8 al de al lado, y a los 15 ms un `NOTIFY` del objetivo como el de cualquier escritura, con 2 s entre vueltas (más que el intervalo de lecturas del canal, así el canal lee en cuanto llega el aviso). Cada código, 3 veces, alternadas; «sin respuesta» = nada en 15 s:

| Código | Corridas con algún error | Objetivo: respuestas | p95 de la peor corrida / la más lenta | Al lado: respuestas | La más lenta |
|---|---|---|---|---|---|
| Antes: `master` sin T-4.30 (`45dc905`) | 0 de 3 | 1,920 × 200 | 664 ms / 786 ms | 384 × 200 | 732 ms |
| Primera versión de T-4.30 (`0de10b5`) | 2 de 3 | 1,882 × 200, 38 × 503 | 5.11 s / 5.31 s | 368 × 200, 16 × 503 | 5.21 s |
| Después, con la ronda 1 (`b9ec731`) | 0 de 3 | 1,920 × 200 | 354 ms / 530 ms | 384 × 200 | 516 ms |

En la primera versión, quien iba a leer la foto se anunciaba antes de tener su conexión: con el aviso, el canal quedaba de líder mientras esperaba el pool, y las peticiones que ya tenían la suya lo esperaban sin soltarla, hasta el plazo del pool; el 503 salía también en el restaurante de al lado, que no comparte nada con el objetivo salvo el pool. Con la ronda 1, quien lee consigue antes su conexión y sólo después se anuncia.

**Del registro de la API** (`t430-antes-costo-40`): caídas de la escucha con los workers en marcha 0 (2 más al parar la API); plazos de candado vencidos 0; pool lleno 0; respuestas 5xx 0.

**Del registro de la API** (`t430-despues-costo-40`): caídas de la escucha con los workers en marcha 0 (2 más al parar la API); plazos de candado vencidos 0; pool lleno 0; respuestas 5xx 0.

**Del registro de la API** (`t430-antes-mixto-1x40`, `t430-antes-mixto-2x40`, `t430-antes-mixto-3x40`): caídas de la escucha con los workers en marcha 0 (2 más al parar la API); plazos de candado vencidos 0; pool lleno 0; respuestas 5xx 0.

**Del registro de la API** (`t430-despues-mixto-1x40`, `t430-despues-mixto-2x40`, `t430-despues-mixto-3x40`): caídas de la escucha con los workers en marcha 0 (2 más al parar la API); plazos de candado vencidos 0; pool lleno 0; respuestas 5xx 0.

## 40 mesas con el código del 24 de diciembre

**Fecha:** 24 de diciembre de 2026 · **Pedida por:** Calvin (registro B19) · **Código:** `f92c217`, `master` de ese día, sin instrumentar.

**Dónde se midió** [medida local]: el contenedor de la sesión, con 4 núcleos (Intel(R) Xeon(R) Processor @ 2.30GHz) y 15.7 GB, PostgreSQL 16.15 (Ubuntu 16.15-0ubuntu0.24.04.1), base nueva `carta_carga_24dic` y la misma disposición y los mismos parámetros que la serie de B19 (6 pantallas por restaurante, 3 comensales por mesa, ciclo de 25 min, la sala entera en la misma fase, 25 min de medición). Es el mismo modelo de procesador que el de la serie de B19, pero **aquí no se repitió el código de antes**: cuánto de la diferencia es del código y cuánto de la máquina no se sabe, y el límite que cuenta para vender lo da staging.

| | 304 p95 / p99 | Lecturas p95 / p99 | Escrituras p95 / p99 | Visible comensal p95 | Visible piso p95 | 5xx | CPU de 2 núcleos | ¿Todos los SLO? |
|---|---|---|---|---|---|---|---|---|
| 2 restaurantes de 40 mesas (240 comensales, 12 pantallas) | 22 ms / 37 ms | 37 ms / 64 ms | 61 ms / 101 ms | 276 ms | 481 ms | 0.000 % | 12.5 % (pico 31 %) | sí |
| 3 restaurantes de 40 mesas (360 comensales, 18 pantallas) | 20 ms / 35 ms | 35 ms / 60 ms | 57 ms / 94 ms | 266 ms | 476 ms | 0.000 % | 17.0 % (pico 37 %) | sí |
| 4 restaurantes de 40 mesas (480 comensales, 24 pantallas) | 24 ms / 51 ms | 41 ms / 90 ms | 77 ms / 174 ms | 310 ms | 486 ms | 0.000 % | 22.6 % (pico 63 %) | sí |

**Umbral en esta máquina: 4 restaurantes de 40 mesas (ninguna falló).**

**Desde una sola IP** (`--ip una`, 5 min con la sala armando, el tramo con más escrituras): con 4 restaurantes, 3 respuestas 429 de 32,133 peticiones y hasta 1,338 peticiones en 10 s. Los topes por IP de la aplicación apenas se tocan (menos de una de cada mil): para medir en staging hasta ahí basta **una** máquina. Lo que la frena es la regla de tasa de Cloudflare, de 300 peticiones por 10 s: sin una excepción para su IP mientras se mide, no pasa ni un restaurante.

**Del registro de la API** (`b24-mixto-2x40`, `b24-mixto-3x40`, `b24-mixto-4x40`): caídas de la escucha con los workers en marcha 0 (2 más al parar la API); plazos de candado vencidos 0; pool lleno 0; respuestas 5xx 0.

**Del registro de la API** (`b24-una-ip-4x40`): caídas de la escucha con los workers en marcha 0 (2 más al parar la API); plazos de candado vencidos 0; pool lleno 0; respuestas 5xx 0.

## Ajustes aplicados (lo que cambió con la medición)

**1. Memoria del piso** (`avisos.memoria_piso`, `comanda.foto_del_piso` y `comanda.comandas_del_piso`; carril D, memoria de estados). `GET /op/mesas` armaba la foto del restaurante entera en cada petición (25 sentencias SQL en `GET /op/mesas` con sus dependencias, según `explicar.py`), **también cuando respondía 304**, y la línea del personal la volvía a armar en cada aviso. Ahora vive en la memoria del worker con las reglas de la del comensal (60 s con la escucha sana, 2 s sin ella, generación tomada antes de leer), la invalida el `NOTIFY` de `carta_restaurante` y, en el worker que atendió, toda escritura del personal (`RutaOp`) y del dueño (`RutaPedidos`); nunca vive más allá de la primera llave en curso o del primer aparato que vence (el reloj no avisa). Las comandas pendientes de `GET /op/comandas` se calculan una vez por foto.

| Ruta (ms de CPU de los workers por petición, lazo cerrado) | 6 mesas vivas, antes | después | 50 mesas vivas, antes | después |
|---|---|---|---|---|
| `GET /op/mesas` → 304 | 25.90 | 2.50 | 25.17 | 3.17 |
| `GET /op/mesas` → 200 | 17.63 | 2.60 | 31.80 | 2.87 |
| `GET /op/comandas` → 304 | 6.50 | 2.43 | 17.63 | 2.67 |
| `GET /op/comandas` → 200 | 6.10 | 2.57 | 14.03 | 2.63 |
| `GET /p/sesion` → 304 (referencia) | 1.13 | 0.60 | 2.93 | 0.60 |
| `GET /p/sesion` → 200 (referencia) | 0.67 | 0.63 | 0.93 | 0.83 |
| `GET /p/menu/{slug}` → 304 | 0.53 | 0.53 | 1.13 | 0.57 |
| `PATCH /p/miembro` | 3.63 | 3.97 | 3.50 | 3.03 |
| `POST /p/orden/items` | 8.73 | 9.40 | 8.93 | 7.73 |

La sonda (`carga.mjs --escenario costo`) pone 3 comensales con su comanda en cada mesa y rota entre todos los comensales y las 3 pantallas para no tocar los límites de tasa; la cifra incluye las dependencias de la ruta (el aparato y la persona en `/op`, dos consultas por índice). **Lo que queda del costo del piso:** cada escritura de un comensal avisa también al restaurante e invalida la foto, que cada worker con líneas del personal vuelve a leer (una vez por intervalo, punto 2). Es la palanca siguiente (abajo, «Palancas que quedan»).

**El mismo sábado comprimido antes y después** (10 restaurantes Chef, ciclo de 5 min: ≈ 3 veces el pico de escrituras del ADR-018; sirve para comparar, no para el umbral):

| | 304 p95 / p99 | Lecturas p95 / p99 | Escrituras p95 / p99 | Visible comensal p95 | Visible piso p95 | 5xx | CPU de 2 núcleos | ¿Todos los SLO? |
|---|---|---|---|---|---|---|---|---|
| Antes | 203 ms / 380 ms | 321 ms / 562 ms | 517 ms / 894 ms | 442 ms | 1.17 s | 0.000 % | 58.2 % (pico 97 %) | **no** (304 p95, 304 p99, lecturas p95, lecturas p99, escrituras p95, escrituras p99, visible piso) |
| Después | 50 ms / 100 ms | 103 ms / 247 ms | 165 ms / 353 ms | 293 ms | 541 ms | 0.000 % | 38.4 % (pico 85 %) | **no** (304 p95, 304 p99) |

**2. Intervalo mínimo entre lecturas de una misma mesa o restaurante** (`Canal.intervalo`: 0.25 s la mesa, 0.5 s el restaurante; carril D). El primer aviso de una clave quieta se lee al instante; los que llegan mientras tanto se juntan en una lectura al cumplirse el intervalo. Avalancha de la nota de la revisión de T-3.20 (2,000 avisos de una mesa en 2.3 s, lector de 20 ms, `avalancha.py` con el `Canal` real): **112 lecturas (48.0 por s) sin intervalo y 11 (4.3 por s) con él**; la primera, a los 0.0 ms en los dos casos. El costo: un segundo cambio de la misma mesa en menos de 0.25 s llega hasta 0.25 s después (medido abajo en «visible por tipo»).

**3. Plazo del candado de la mesa en las escrituras del comensal** (`orden.PLAZO_CANDADO_COMENSAL_MS` = 3 s; carril F; nota del code-review del PR 61). Pedir, cambiar, quitar, confirmar, deshacer, «No voy a pedir», llamar al mesero, cerrar la cuenta, la propina, «Ya pagué» y «No lo conozco» fijan `lock_timeout` antes de tomar la mesa; pasado el plazo, `app.core.errores` traduce el 55P03 a **503 `SERVICIO_OCUPADO` con `Retry-After: 2`** (declarado en el contrato de esas rutas). El teléfono ya lo trata como fallo transitorio (`esTransitorio`: todo 5xx) y conserva la `Idempotency-Key`. Con una transacción que retiene la sesión 8 s (`carga.mjs --escenario candado`):

| Escritura | Antes | Después |
|---|---|---|
| `POST /p/llamar-mesero` | 201 a los 7.56 s | 503 `SERVICIO_OCUPADO` a los 6.01 s (`Retry-After: 2`) |
| `POST /p/orden/items` | 201 a los 7.55 s | 503 `SERVICIO_OCUPADO` a los 3.01 s (`Retry-After: 2`) |

Por qué 3 s: en la cola de los ajustes (`lineas-5000-sin-personal`, `barrido-15`, `sensibilidad-20-llegada-repartida`, `despliegue-2000`, `mixto-5x40`) hubo escrituras de hasta 3.87 s en total y el plazo no venció ninguna vez (0 en el registro de la API): lo lento no era la espera del candado; y corta mucho antes de lo que una persona espera frente al teléfono. **Una segunda escritura sobre la misma mesa puede tardar dos plazos** (la llamada de la tabla, 6.01 s): `lock_timeout` cuenta por espera, y la segunda espera primero el turno de la fila, que tiene la primera, y después a la transacción que la retiene. **No entran** `entrar`, salir de la mesa ni el alias: comparten el candado con acciones del personal y quedan como estaban (dato por conseguir: si el piloto ve esperas ahí).

**4. Tope de líneas por restaurante** (`avisos.MAX_POR_RESTAURANTE` = 1,500 por worker, la cuarta parte de los 6,000; carril D; nota de la revisión de T-3.20). La fórmula (24 × mesas activas + 2 × personal) dejaba que un inquilino de 6,000 ÷ 24 = 250 mesas llenara un worker. Con 1,500 por worker caben 750 comensales del mismo restaurante por worker aun con dos líneas cada uno durante una reconexión [supuesto: el solape de la reconexión], más que el plan de paga más grande (40 mesas × 12 = 480 personas, decisión de Calvin del 13 de noviembre, 04 §11), y un restaurante lleno no deja sin líneas a los demás (prueba `test_un_restaurante_lleno_no_deja_sin_lineas_a_los_demas`).
  Memoria: con 5,000 líneas abiertas, cada worker llegó a 385 MB (cota alta de ≈ 158 KB por línea contando toda la memoria del proceso); 1,500 líneas de un solo restaurante son, a esa cuenta, ≈ 231 MB.

**5. Pool de conexiones agotado → 503, no 500** (`app.core.errores.manejar_pool_lleno`). En la primera corrida del despliegue con 2,034 líneas, la ráfaga de reconexión dejó 5 respuestas 500 (CPU pico 98 %): el registro de la API de esa corrida dice `QueuePool limit of size 10 overflow 10 reached` (el pool de 10 + 10 conexiones de cada worker, `POOL_TIMEOUT_SEGUNDOS` 5 s). Ahora es 503 `SERVICIO_OCUPADO` con `Retry-After: 2`, como el plazo del candado: el teléfono lo trata como transitorio y la línea reintenta sola. **Puede salir en cualquier ruta**, también en las que no lo declaran en el contrato (la revisión de la maestra lo reprodujo en `GET /p/sesion`, `GET /p/sesion/eventos` y `POST /p/llamar-mesero` con las conexiones del pool retenidas; 04 §11, ronda 1 de T-4.4): el contrato lo declara donde además puede vencer el plazo del candado.

**6. El costo de reabrir una línea en la ventana de reconexión** (`avisos.COSTO_APERTURA_S`, ADR-018 punto 8). La ventana al azar que manda el `hola` se calculaba con 4.2 ms por línea [documento: `2026-11-13-eventos-frente-a-sondeo.md` §3.3, medido antes de la Fase 3]; con ella las 2,034 líneas volvieron casi a la vez y saturaron los dos núcleos. Ahora es 10 ms [supuesto de esta corrida, contrastado abajo]; la corrida del despliegue con el código final midió ≈ 8.9 ms de CPU por línea reabierta (la CPU de los 30 s de después menos la de los 30 s de antes, entre las líneas reabiertas), con 0 respuestas 5xx y CPU pico 97 %. Con 2 workers y 5,000 líneas cada uno, la ventana es de ≈ 100 s.

**7. Índice para `GET /op/comandas?estado=servida`** (nota de la integración de T-3.4): **no hizo falta**: sus 11 sentencias tardan como mucho 2.6 ms con la base de abajo; el planificador lee entera restaurante:151, restaurante:1, mesa:47, orden_personal:10687, comanda_orden:144, usuario:1, porque con esta base le sale más barato: con `enable_seqscan = off` usa índices (1.4 ms) («Consultas críticas»).

**8. Al confirmar, los platillos que ya no se piden** (`orden._items_que_ya_no_se_piden`; carril F). La comprobación usaba `NOT IN` sobre los platillos pedibles de **todos** los restaurantes: 3.4 ms con `Seq Scan` en platillo:10100, categoria_menu:755, un costo que crece con los inquilinos. Ahora es un `NOT EXISTS` por el platillo de cada ítem (`platillo_id` es NOT NULL: mismo resultado, y lo cubren las tres variantes de `test_un_platillo_que_salio_del_menu_no_se_confirma`): 0.039 ms, sin `Seq Scan`.


## Escenarios de 02 §10.3

SLO de 02 §10.2 medidos en el cliente (incluyen la cola del bucle de eventos; sin la red del celular ni Cloudflare). «Visible» es el cambio visible (AC-40.10) con el criterio del informe de T-3.20: desde que termina la escritura hasta que otra pantalla de la mesa (comensal) o del piso (personal) tiene el estado nuevo.

| Escenario | 304 p95 / p99 (≤ 30 / 80 ms) | Lecturas p95 / p99 (≤ 150 / 400 ms) | Escrituras p95 / p99 (≤ 300 / 800 ms) | Visible comensal p95 (≤ 1 s) | Visible piso p95 (≤ 1 s) | 5xx (< 0.1 %) | CPU de 2 núcleos (≤ 70 %) | ¿Todos? |
|---|---|---|---|---|---|---|---|---|
| Sábado, 15 Chef (270 comensales, 45 pantallas) | 22 ms / 40 ms | 63 ms / 122 ms | 79 ms / 180 ms | 261 ms | 418 ms | 0.000 % | 22.1 % (pico 64 %) | sí |
| Sábado, 20 Chef (360 comensales, 60 pantallas) | 34 ms / 69 ms | 80 ms / 204 ms | 115 ms / 307 ms | 305 ms | 461 ms | 0.002 % | 30.2 % (pico 83 %) | **no** (304 p95) |
| Sensibilidad: 20 Chef con la llegada repartida en 7.5 min (medio ciclo) en lugar de la sala en fase | 32 ms / 59 ms | 66 ms / 127 ms | 89 ms / 189 ms | 256 ms | 408 ms | 0.000 % | 28.6 % (pico 55 %) | **no** (304 p95) |
| Mixto: 1 restaurante de 40 mesas, 6 pantallas, ciclo de 25 min, 25 min | 26 ms / 48 ms | 101 ms / 228 ms | 58 ms / 144 ms | 249 ms | 489 ms | 0.000 % | 8.1 % (pico 23 %) | sí |
| Mixto: 2 restaurantes de 40 mesas, 6 pantallas, ciclo de 25 min, 25 min | 29 ms / 55 ms | 111 ms / 275 ms | 78 ms / 189 ms | 310 ms | 504 ms | 0.000 % | 16.4 % (pico 45 %) | sí |
| Mixto: 3 restaurantes de 40 mesas, 6 pantallas, ciclo de 25 min, 25 min | 34 ms / 70 ms | 120 ms / 297 ms | 110 ms / 305 ms | 313 ms | 554 ms | 0.000 % | 24.3 % (pico 71 %) | **no** (304 p95) |
| Mixto: 5 restaurantes de 40 mesas, 6 pantallas, ciclo de 25 min, 25 min | 138 ms / 359 ms | 409 ms / 750 ms | 627 ms / 1.20 s | 549 ms | 1.57 s | 0.000 % | 42.8 % (pico 97 %) | **no** (304 p95, 304 p99, lecturas p95, lecturas p99, escrituras p95, escrituras p99, visible piso) |
| Mixto: 10 restaurantes de 40 mesas (el de 02 §10.1), 6 pantallas, ciclo de 25 min, 30 min | 325 ms / 621 ms | 711 ms / 1.07 s | 868 ms / 1.31 s | 6.43 s | 9.82 s | 0.001 % | 74.7 % (pico 99 %) | **no** (304 p95, 304 p99, lecturas p95, lecturas p99, escrituras p95, escrituras p99, visible comensal, visible piso, CPU) |
| Personal en modo degradado (sondeo de 5 s, sin línea), 34 Chef; el piso visible se compara con el intervalo del sondeo más una lectura (5.15 s) | 19 ms / 37 ms | 58 ms / 101 ms | 51 ms / 83 ms | 272 ms | 4.94 s | 0.000 % | 38.9 % (pico 56 %) | sí |
| Líneas sostenidas: 5,000 comensales, 1 escritura por minuto por mesa, 10 min | 81 ms / 189 ms | 123 ms / 499 ms | 93 ms / 693 ms | 5.32 s | — | 0.001 % | 89.8 % (pico 100 %) | **no** (304 p95, 304 p99, lecturas p99, visible comensal, CPU) |
| Modo degradado: 1,000 comensales con sondeo de 3 s, 10 min | 4.0 ms / 12 ms | 110 ms / 110 ms | — | — | — | 0.000 % | 21.0 % (pico 40 %) | sí |
| Ráfaga de escaneos: 100 `entrar` en 60 s | 7.4 ms / 31 ms | 26 ms / 41 ms | 29 ms / 185 ms | — | — | 0.000 % | 5.6 % (pico 13 %) | sí |
| Confirmaciones: 50 por minuto, 20 % repetidas | 34 ms / 40 ms | 37 ms / 49 ms | 42 ms / 60 ms | — | 464 ms | 0.000 % | 9.9 % (pico 18 %) | **no** (304 p95) |

- **Ráfaga:** de escanear a tener el estado de la mesa (`mesa/ver`, menú, `entrar` con la llave y `GET /p/sesion`), p95 55 ms; `entrar` p95 31 ms.
- **Confirmaciones e idempotencia:** 237 confirmaciones que mandaron la ronda y 237 comandas en la base (ninguna de más ni de menos); 56 repeticiones con la misma clave dieron la misma respuesta y ninguna distinta.
- **Mixto:** 363 mesas completaron su ciclo (de la llave a la mesa limpia); `GET /op/mesas` p95 812 ms, `GET /p/sesion` p95 374 ms.
- **Personal degradado:** 102 pantallas preguntando cada 5 s: `GET /op/mesas` p95 75 ms y CPU 38.9 %.

**Cambio visible por tipo de escritura** (corrida «barrido-15»):

| Escritura → quién la ve | n | p50 | p95 | p99 | máx. |
|---|---|---|---|---|---|
| `comensal:p_confirmar` | 542 | 18 ms | 56 ms | 240 ms | 24.99 s |
| `comensal:p_cuenta_cerrar` | 540 | 20 ms | 145 ms | 1.20 s | 2.74 s |
| `comensal:p_item` | 2,640 | 23 ms | 69 ms | 228 ms | 377 ms |
| `comensal:p_item_cambiar` | 894 | 234 ms | 330 ms | 450 ms | 540 ms |
| `piso:p_confirmar` | 813 | 68 ms | 336 ms | 473 ms | 531 ms |
| `piso:p_cuenta_cerrar` | 810 | 74 ms | 442 ms | 562 ms | 2.50 s |
| `piso:p_llamar` | 93 | 67 ms | 474 ms | 479 ms | 479 ms |
| `piso:p_ya_pague` | 810 | 80 ms | 442 ms | 725 ms | 5.20 s |

**Qué ruta pesa en el 304** (la del piso vuelve a armar la foto cuando un aviso la invalidó; la del comensal lee la memoria de estados):

| Corrida | Ruta | n | p50 | p95 | p99 |
|---|---|---|---|---|---|
| barrido-15 | `GET op_comandas` | 8,908 | 8.1 ms | 25 ms | 41 ms |
| barrido-15 | `GET op_mesas` | 832 | 5.0 ms | 40 ms | 75 ms |
| barrido-15 | `GET p_menu` | 4,879 | 1.1 ms | 6.1 ms | 12 ms |
| barrido-15 | `GET p_sesion` | 499 | 1.0 ms | 9.2 ms | 24 ms |
| sensibilidad-20-llegada-repartida | `GET op_comandas` | 9,942 | 12 ms | 37 ms | 64 ms |
| sensibilidad-20-llegada-repartida | `GET op_mesas` | 836 | 5.4 ms | 40 ms | 100 ms |
| sensibilidad-20-llegada-repartida | `GET p_menu` | 5,009 | 1.2 ms | 8.1 ms | 20 ms |
| sensibilidad-20-llegada-repartida | `GET p_sesion` | 481 | 1.1 ms | 11 ms | 41 ms |
| mixto-2x40 | `GET op_comandas` | 12,253 | 12 ms | 33 ms | 62 ms |
| mixto-2x40 | `GET op_mesas` | 1,098 | 6.4 ms | 35 ms | 203 ms |
| mixto-2x40 | `GET p_menu` | 7,066 | 1.2 ms | 4.2 ms | 10 ms |
| mixto-2x40 | `GET p_sesion` | 483 | 1.3 ms | 20 ms | 47 ms |
| mixto-3x40 | `GET op_comandas` | 18,299 | 13 ms | 40 ms | 77 ms |
| mixto-3x40 | `GET op_mesas` | 1,736 | 6.5 ms | 37 ms | 117 ms |
| mixto-3x40 | `GET p_menu` | 10,798 | 1.3 ms | 5.7 ms | 13 ms |
| mixto-3x40 | `GET p_sesion` | 664 | 1.4 ms | 23 ms | 177 ms |

## Verificaciones del ADR-018

| Verificación | Dónde | Resultado | ¿Cumple? |
|---|---|---|---|
| 1 · Búfer del borde de Cloudflare | staging, 5 de diciembre | sus cifras, en [`2026-12-05-lineas-staging.md`](2026-12-05-lineas-staging.md) | sí (staging) |
| 2 · Corte de 15 min de Railway | staging, 5 de diciembre | ídem; falta la mitad «una sin latido muere a los 5 min» | en parte (staging) |
| 3 · Gracia de despliegue (2,000 líneas) | local: `SIGHUP` al maestro de uvicorn (reemplaza cada worker cuando el nuevo está listo; en Railway cambia el contenedor entero) | 2,034 líneas abiertas; reconectadas el 50 % a los 17 s, el 99 % a los 33 s y todas a los 69 s; 0 respuestas 5xx y 5 cortes de red de los workers que se apagaban; CPU pico 97 %; reabrir una línea costó ≈ 8.9 ms de CPU (la diferencia de CPU de los 30 s de después y los de antes, entre las líneas reabiertas) | **no** (99 % en ≤ 30 s, 0 5xx, CPU ≤ 85 %) |
| 4 · Carga sostenida (5,000 líneas en 1,667 mesas de 84 restaurantes con una pantalla del personal cada uno, 1 evento por minuto por mesa, 10 min) | local | visible p95 5.32 s; CPU 89.8 %; **sin el personal** (las mismas líneas, 5 min): visible p95 392 ms, CPU 51.8 % | **no** (p95 ≤ 1 s, CPU ≤ 70 %) |
| 5 · Pérdida de la escucha (2,000 líneas; la escucha de un worker cortada 30 s) | local: `pg_terminate_backend` cada 0.3 s de `carta-escucha-12156` | máx. visible 25.04 s; 0 escrituras con > 60 s; 5xx 0.000 %; CPU pico 51 % | sí (ninguna > 60 s, 0 5xx, CPU ≤ 85 %) |
| 6 · Modo degradado | local, sin línea (el teléfono sondea por fase) | 1,000 comensales: 304 p95 4.0 ms, CPU 21.0 %; la ruta bloqueada en Cloudflare (403) queda para staging | sí (local) |
| 6b · Abuso (una IP abre 700 líneas con identidades distintas) | local | 111 aperturas con 429 `DEMASIADAS_LINEAS` (tope de 300 por IP y worker); los demás: visible p95 40 ms; CPU 19.7 % | sí (429 y CPU ≤ 70 %) |
| 6c · Drenado de Railway | staging, 5 de diciembre | sus cifras, en [`2026-12-05-lineas-staging.md`](2026-12-05-lineas-staging.md) | sí (staging) |
| 7 · iPhone en segundo plano | manual, «Tres teléfonos y un iPhone» (P1, domingo 20) | — | pendiente (Calvin) |

**Del registro de la API** (las corridas `lineas-5000-sin-personal`, `barrido-15`, `sensibilidad-20-llegada-repartida`, `despliegue-2000`, `mixto-5x40`, con la CPU pico en 97 %; [`pruebas/carga/registro.py`](../../../pruebas/carga/registro.py) cuenta sus líneas):

- **La nota 3 de la revisión de T-3.20** (un bucle de eventos bloqueado más de 3 s cuenta como escucha caída, vacía la memoria y reparte otra vez): 0 caídas de la escucha con los workers en marcha, también con la CPU al tope. Las 4 que registra son de workers que se apagan, en el despliegue y al parar la API al terminar (salen menos de 2 s después de su «Waiting for application shutdown.»): la escucha se cierra con su worker y lo anota como caída. **Para T-4.2:** una alerta sobre «escucha de avisos caída» sonaría en cada despliegue.
- Plazos de candado vencidos: 0; pool de conexiones lleno: 0; respuestas 5xx registradas: 0.

**Del registro de la API** (las corridas `mixto-1x40`, `mixto-2x40`, `mixto-3x40`, con la CPU pico en 71 %; [`pruebas/carga/registro.py`](../../../pruebas/carga/registro.py) cuenta sus líneas):

- Caídas de la escucha con los workers en marcha: 0; 2 más de workers que se apagan al parar la API.
- Plazos de candado vencidos: 0; pool de conexiones lleno: 0; respuestas 5xx registradas: 0.

## La regla de tasa de Cloudflare (300 peticiones por 10 s por IP)

Decisión de Calvin del 13 de noviembre: la regla se deja como está y se mide aquí. Se mide, en local, cuántas peticiones hace en 10 s un restaurante con todo su wifi detrás de **una** IP (comensales y personal), y cuánto sube al redesplegar (todas las líneas reconectan con la ventana al azar del `hola`):

| Corrida | Peticiones en la peor ventana de 10 s, por IP (p50 / máx.) | Por teléfono en esa ventana |
|---|---|---|
| mixto-10x40 (126 teléfonos por IP) | 329 / 365 | 2.9 |
| barrido-15 (21 teléfonos por IP) | 117 / 139 | 6.6 |
| despliegue-2000 (59 teléfonos por IP) | 117 / 155 | 2.6 |

**Lectura** [medida local; el borde suma los recursos estáticos y las fotos de la misma zona, que aquí no hay, así que en el borde las cifras son mayores]: mixto-10x40, 365 con 126 teléfonos; barrido-15, 139 con 21 teléfonos; despliegue-2000, 155 con 59 teléfonos. **mixto-10x40 pasa la regla de 300**: con ella, Cloudflare bloquearía 10 s a todo ese restaurante (la regla es por IP y centro de datos). A ≈ 6.6 peticiones por teléfono en 10 s (el peor caso medido), una IP aguanta ≈ 45 teléfonos. **El valor definitivo sale de staging** (la corrida 6 de abajo cuenta por el propio borde) y lo aplica la maestra en Cloudflare con el visto bueno de Calvin; esta sesión no toca Cloudflare.

## Consultas críticas (`EXPLAIN ANALYZE`)

Base: 10,100 platillos, 9,288 sesiones, 28,061 comensales, 17,469 ítems, 2,333 comandas, 2,490 mesas en 151 restaurantes. 246 sentencias distintas de 19 rutas calientes; 232 explicadas (las demás son escrituras que chocan con una clave única al repetirlas: se miden en las corridas). **La más lenta: 2.6 ms** (límite: 20 ms): **ninguna pasa de 20 ms**.

Un `Seq Scan` se repite con `enable_seqscan = off`: si desaparece, hay índice y el planificador leyó la tabla entera porque con esta base le sale más barato; si queda, **no hay índice que la sirva**.

| Ruta | Sentencias | La más lenta (ejecución) | Planeación máx. | Con `Seq Scan` (tabla:filas) | Sin índice que la sirva |
|---|---|---|---|---|---|
| `POST /op/entrar` | 7 | 0.093 ms | 0.1 ms | `restaurante:151`, `restaurante:1` | ninguno |
| `POST /op/mesas/{id}/dar-entrada` | 12 | 0.3 ms | 0.1 ms | `restaurante:151`, `restaurante:1`, `restaurante:1`, `ajuste_restaurante:1` | ninguno |
| `POST /p/mesa/ver` | 2 | 0.050 ms | 0.1 ms | `restaurante:151`, `restaurante:1` | ninguno |
| `GET /p/menu/{slug}` | 2 | 0.2 ms | 0.2 ms | `restaurante:1` | ninguno |
| `POST /p/sesion/entrar` | 21 | 0.3 ms | 0.3 ms | `restaurante:151`, `restaurante:1`, `ajuste_restaurante:1`, `restaurante:151` | ninguno |
| `GET /p/sesion` | 7 | 0.057 ms | 0.2 ms | `restaurante:151` | ninguno |
| `POST /p/orden/items` | 15 | 0.2 ms | 0.3 ms | `restaurante:151` | ninguno |
| `PATCH /p/orden/items/{id}` | 14 | 0.2 ms | 0.3 ms | `restaurante:151` | ninguno |
| `POST /p/orden/confirmar` | 28 | 0.2 ms | 0.2 ms | `restaurante:151` | ninguno |
| `POST /p/llamar-mesero` | 6 | 0.1 ms | 0.3 ms | `restaurante:151` | ninguno |
| `GET /op/mesas` | 25 | 0.1 ms | 0.3 ms | `restaurante:151`, `restaurante:1`, `restaurante:1`, `ajuste_restaurante:1`, `operador_restaurante:1` | ninguno |
| `GET /op/comandas` | 8 | 0.1 ms | 0.5 ms | `restaurante:151`, `restaurante:1` | ninguno |
| `GET /op/comandas?estado=servida` | 11 | 2.6 ms | 0.6 ms | `restaurante:151`, `restaurante:1`, `mesa:47`, `orden_personal:10687`, `comanda_orden:144`, `usuario:1` | ninguno |
| `GET /op/mesas/{id}` | 27 | 0.053 ms | 0.4 ms | `restaurante:151`, `restaurante:1` | ninguno |
| `POST /op/comandas/{id}/atender` | 14 | 0.053 ms | 0.4 ms | `restaurante:151`, `restaurante:1` | ninguno |
| `POST /op/comandas/{id}/servir` | 15 | 0.2 ms | 0.4 ms | `restaurante:151`, `restaurante:1` | ninguno |
| `POST /p/cuenta/cerrar` | 16 | 0.2 ms | 0.3 ms | `restaurante:151` | ninguno |
| `GET /op/mesas (20 mesas)` | 15 | 0.082 ms | 0.2 ms | `restaurante:151`, `restaurante:1`, `restaurante:1`, `ajuste_restaurante:1`, `operador_restaurante:1` | ninguno |
| `G1 alertas.comandas_sin_atender` | 1 | 0.095 ms | 0.4 ms | `restaurante:0` | ninguno |

**G1** (`alertas.comandas_sin_atender`, de T-4.2: recorre las comandas abiertas cada 5 min en el worker que tiene el candado; nota de su integración para esta tarea): 0.095 ms con `idx_comanda_abierta`, `uq_mesa_id_restaurante_id`, `uq_sesion_grupal_id_mesa_id`: el índice parcial de las comandas pendientes ya la sirve (su tamaño va con las comandas sin servir, no con el historial), así que **no hace falta una migración**. En esta base no queda ninguna comanda abierta (el sembrador las sirve antes de liberar): el plan es el de una cocina al día.

Las cinco más lentas:

| Ruta | Ejecución | Sentencia (inicio) |
|---|---|---|
| `GET /op/comandas?estado=servida` | 2.6 ms | `SELECT comanda_orden.comanda_id, miembro_sesion.id, miembro_sesion.alias, item_orden.id AS id_1, item_orden.or…` |
| `POST /p/sesion/entrar` | 0.3 ms | `UPDATE llave_mesa SET sesion_id=$1::UUID, entradas_qr=$2::SMALLINT WHERE llave_mesa.id = $3::UUID…` |
| `POST /op/mesas/{id}/dar-entrada` | 0.3 ms | `UPDATE llave_mesa SET sustituida_en=greatest(clock_timestamp(), llave_mesa.creada_en) WHERE llave_mesa.sustitu…` |
| `POST /p/sesion/entrar` | 0.3 ms | `INSERT INTO evento_analitica (restaurante_id, mesa_id, sesion_id, miembro_id, tipo, propiedades, ip_hash, user…` |
| `GET /op/comandas?estado=servida` | 0.3 ms | `SELECT comanda.id, comanda.restaurante_id, comanda.mesa_id, comanda.sesion_id, comanda.secuencia, comanda.esta…` |

## Palancas que quedan (en orden de ganancia)

1. **La foto del piso en cada escritura de un comensal.** Toda escritura de un comensal avisa también a `carta_restaurante` (el disparador de T-3.0 manda el restaurante de la sesión), y con razón: el piso enseña la última acción de cada mesa (`ultima_accion_en`, de la que sale el estatus verde, amarillo o rojo), si hay platillos sin confirmar y el estado de la orden de cada comensal, y toda escritura mueve alguno. Cada worker con líneas del personal de ese restaurante vuelve a armar la foto (desde T-4.30, 15 sentencias SQL en `GET /op/mesas` con sus dependencias, según `explicar.py`; antes, 26, 25 distintas) como mucho una vez cada 0.5 s (punto 2). El camino (b), armar la foto con menos consultas, lo hizo T-4.30 (sección «La foto del piso en una lectura por restaurante»); queda el (a): que el piso vea la última acción al minuto (el estatus se mide en minutos) y que el disparador avise al restaurante sólo por lo que el piso enseña (migración con `/migracion`; toca T-3.0 y T-3.16), con su decisión. Menos avisos son menos fotos y menos ráfagas de lecturas de las pantallas (punto 2).
2. **La ráfaga de lecturas tras cada aviso.** Desde T-4.30 las comandas salen de la foto y casi todo `GET /op/comandas` sale de la memoria del worker; aun así su 304 tiene p95 38 ms con 2 restaurantes de 40 mesas en esta máquina (la CPU en 17.6 %): cada aviso hace que todas las pantallas del restaurante lean a la vez, y la última espera su turno en el worker. Caminos: menos avisos (punto 1, a), que las pantallas no relean todas en el mismo instante (el cliente del canal, T-3.21), o más workers (punto 4).
3. **Réplicas** al acercarse a ≈ 10,000 líneas (02 §10.3), que `NOTIFY` ya soporta.
4. **Más workers** sólo con la medición de staging (registro B11: se queda en 2).

## Lo que falta en staging (no antes del lunes 21 de diciembre; cada corrida la avisa la maestra a Calvin)

Esta sesión no puede sembrar la base de staging, crear restaurantes sin Firebase ni medir capacidad desde una sola IP (la regla de Cloudflare y el cubo `DIRECTO` cortan antes que el servidor; nota de la maestra en el brief). Nunca contra producción: los generadores se niegan (`pruebas/carga/lib/red.mjs`).

**Pasos previos (Calvin y la maestra):**

1. **Calvin siembra staging** desde su laptop con la URL de la base de staging: `ENTORNO=staging DOMINIO=staging.carta.cooking DOMINIO_PANEL=panel-staging.carta.cooking DATABASE_URL=<la de staging> uv run python scripts/sembrar_carga.py --restaurantes 84 --mesas 20 --personal 3 --platillos 50 --salida <manifiesto A fuera del repo> --confirmo-staging --base-esperada <nombre de la base de staging>` (84 × 20 mesas alcanzan para las 5,000 líneas; el sábado usa las 6 primeras de cada uno) y, para el mixto, `… --restaurantes 10 --desde 101 --mesas 40 --personal 6 --salida <manifiesto B> --confirmo-staging --base-esperada <el mismo nombre>` (como el `manif-B` de la corrida local). El manifiesto lleva credenciales de prueba: va a quien corre el generador por un canal privado, nunca por el chat ni el repositorio. Al terminar, `--retirar` los da de baja.
2. **Varias IP de origen (lo decide Calvin; lo organiza la maestra).** Desde una sola IP cortan antes que el servidor la regla de Cloudflare (300 peticiones por 10 s) y los topes por IP de la app, que son constantes del código y no variables de Railway: 300 líneas por IP y worker (`avisos.MAX_POR_IP`), 600 peticiones sin cookie por minuto y worker y 30 `POST /op/entrar` por minuto y worker. Con lo medido aquí, un restaurante Chef del sábado hace hasta 139 peticiones en 10 s, así que caben 2 restaurantes por IP sin tocar la regla: para el umbral de arriba hacen falta ≈ 8 máquinas (o sesiones) generadoras, cada una con su parte del manifiesto (`--desde` y `--restaurantes`). Las 5,000 líneas piden al menos 9 IP (600 líneas por IP con 2 workers). Una excepción temporal de la regla para esas IP es la alternativa para Cloudflare, no para los topes de la app.
   **Para los restaurantes de 40 mesas basta una máquina** con una excepción temporal para su IP: medido en local el 24 de diciembre con 4 restaurantes («40 mesas con el código del 24 de diciembre»). La excepción es una regla propia, sólo para esa IP y sólo para `staging.carta.cooking`; la regla de tasa no se toca. Se mide justo antes de vender ese plan (Calvin, 24 de diciembre de 2026, registro B29).
3. `scripts/railway.py estado` limpio y el panel **Metrics** del servicio `api` abierto (CPU y memoria por réplica: las lee Calvin).

| # | Qué mide | Comando (desde cada máquina generadora, con su parte del manifiesto) | Duración |
|---|---|---|---|
| 1 | Umbral del sábado en Railway (las mediciones 1, 2, 3 y 4 del modelo de capacidad) | `node pruebas/carga/carga.mjs --base https://staging.carta.cooking --escenario sabado --manifiesto $M --restaurantes <R> --ciclo-s 900 --calentar 60 --duracion 900`, con R subiendo desde 10 | ≈ 17 min por punto |
| 2 | Mixto realista (02 §10.3) | `… --escenario sabado --manifiesto $MB --restaurantes 10 --mesas 40 --por-mesa 3 --pantallas 6 --ciclo-s 1500 --calentar 120 --duracion 1800` | 33 min |
| 3 | Gracia de despliegue (verificación 3) | `… --escenario lineas --comensales 2000 --duracion 180` y, a los 60 s, `uv run python scripts/railway.py redesplegar api --esperar` | 5 min |
| 4 | Líneas sostenidas (verificación 4) | `… --escenario lineas --comensales 5000 --duracion 600`, repartido en ≥ 9 IP | 13 min |
| 5 | Pérdida de la escucha (verificación 5) | sólo con acceso a la base de staging (`pg_terminate_backend`): queda medida en local | — |
| 6 | Regla de Cloudflare por IP (medición 6) | `… --escenario sabado --restaurantes 1 --duracion 300` desde una IP y, durante, un redespliegue: cuenta los 429 del borde | 6 min |
| 7 | `GET /p/menu` desde el borde (SLO p95 ≤ 100 ms) | `… --escenario rafaga --comensales 100` | 2 min |

**Los objetivos de 02 §10.2 son del origen y desde fuera las latencias llevan sumada la red.** Contra staging, `carga.mjs` mide antes la red sola (`red_ida_y_vuelta_ms`, 30 veces `GET /health` sin carga), y el `304` se juzga con la `latencia_ms` del registro de acceso del servicio, que la maestra lee con `scripts/railway.py logs api`. Esa cifra no cuenta la espera antes de que el worker tome la petición: la del cliente menos la red es la cota alta.

En staging `carga.mjs` no lee la CPU (`/proc` es de la máquina local): la CPU y la memoria salen del panel de Railway.

## Corridas que están en los datos y no cuentan

- `previo-costo-6-antes` (2026-12-19T20:35:19.478Z): primera ronda de la sonda del costo: tocaba los límites de tasa por miembro y por persona; se repitió con la sonda corregida. Queda en los datos para que se vea.
- `previo-costo-50-antes` (2026-12-19T20:35:45.627Z): primera ronda de la sonda del costo: tocaba los límites de tasa por miembro y por persona; se repitió con la sonda corregida. Queda en los datos para que se vea.
- `previo-candado-antes` (2026-12-19T20:36:17.722Z): primera ronda de la sonda del candado: mandaba las dos escrituras una tras otra (la segunda salía con el candado ya suelto); se repitió con las dos a la vez. Queda en los datos para que se vea.
- `previo-costo-6-despues` (2026-12-19T20:42:42.272Z): primera ronda de la sonda del costo: tocaba los límites de tasa por miembro y por persona; se repitió con la sonda corregida. Queda en los datos para que se vea.
- `previo-costo-50-despues` (2026-12-19T20:42:59.302Z): primera ronda de la sonda del costo: tocaba los límites de tasa por miembro y por persona; se repitió con la sonda corregida. Queda en los datos para que se vea.
- `previo-candado-despues` (2026-12-19T20:43:29.793Z): primera ronda de la sonda del candado: mandaba las dos escrituras una tras otra (la segunda salía con el candado ya suelto); se repitió con las dos a la vez. Queda en los datos para que se vea.
- `previo-estres-10-despues` (2026-12-19T20:43:40.043Z): corrida anterior con la misma etiqueta y el código de la rama a esa hora; cuenta la última. Queda en los datos para que se vea.
- `previo-ventana-5min-barrido-20` (2026-12-19T20:49:46.823Z): la ventana de medición (300 s) no cubría el ciclo entero de la mesa, sólo el armado; se rehízo con la ventana del ciclo entero. Queda en los datos para que se vea.
- `previo-despliegue-2000` (2026-12-19T21:33:54.736Z): primera corrida del despliegue, con la ventana de reconexión de 4.2 ms por línea: la ráfaga saturó los dos núcleos y agotó el pool de conexiones (respuestas 500); se repitió con el código final (ajustes 5 y 6). Queda en los datos para que se vea.
- `previo-t430-antes-costo-40` (2026-12-22T08:24:25.910Z): primera cola del «antes» de T-4.30; se repitió entera, con una API nueva, porque su mixto corrió a la vez que la suite de pytest. Queda en los datos para que se vea.
- `previo-t430-antes-mixto-1x40` (2026-12-22T08:26:10.453Z): corrió a la vez que la suite de pytest sobre el mismo PostgreSQL, que no está fijado a un núcleo: la medición no cuenta; se repitió con la máquina quieta. Queda en los datos para que se vea.
- `previo-t430-c873060-costo-40` (2026-12-22T09:18:54.592Z): «antes» de la primera medición de T-4.30, con el commit base `c873060` (sin T-4.28 ni T-4.29, que ya están en `master`); la ronda 1 de revisión rehízo el «antes» con la punta de `master` en la misma sesión que el «después». Queda en los datos para que se vea.
- `previo-t430-c873060-mixto-1x40` (2026-12-22T09:20:38.964Z): «antes» de la primera medición de T-4.30, con el commit base `c873060` (sin T-4.28 ni T-4.29, que ya están en `master`); la ronda 1 de revisión rehízo el «antes» con la punta de `master` en la misma sesión que el «después». Queda en los datos para que se vea.
- `previo-t430-c873060-mixto-3x40` (2026-12-22T09:47:44.709Z): «antes» de la primera medición de T-4.30, con el commit base `c873060` (sin T-4.28 ni T-4.29, que ya están en `master`); la ronda 1 de revisión rehízo el «antes» con la punta de `master` en la misma sesión que el «después». Queda en los datos para que se vea.
- `previo-t430-primera-costo-40` (2026-12-22T10:15:14.752Z): «después» de la primera versión de T-4.30 (`9efe5dd`), cuya lectura compartida podía agotar el pool (ronda 1 de revisión, punto 1, y «La ráfaga con un aviso a mitad»); se rehízo con la corrección. Queda en los datos para que se vea.
- `previo-t430-primera-mixto-1x40` (2026-12-22T10:16:42.262Z): «después» de la primera versión de T-4.30 (`9efe5dd`), cuya lectura compartida podía agotar el pool (ronda 1 de revisión, punto 1, y «La ráfaga con un aviso a mitad»); se rehízo con la corrección. Queda en los datos para que se vea.
- `previo-t430-primera-mixto-2x40` (2026-12-22T10:43:47.327Z): «después» de la primera versión de T-4.30 (`9efe5dd`), cuya lectura compartida podía agotar el pool (ronda 1 de revisión, punto 1, y «La ráfaga con un aviso a mitad»); se rehízo con la corrección. Queda en los datos para que se vea.
- `previo-t430-primera-mixto-3x40` (2026-12-22T11:10:54.483Z): «después» de la primera versión de T-4.30 (`9efe5dd`), cuya lectura compartida podía agotar el pool (ronda 1 de revisión, punto 1, y «La ráfaga con un aviso a mitad»); se rehízo con la corrección. Queda en los datos para que se vea.
- La ráfaga `antes` de `45dc905` con un aviso al empezar cada vuelta (640 × 200; la más lenta, 821 ms): con un aviso al empezar cada vuelta, el canal leía al empezar y el aviso de la mitad le llegaba dentro de su intervalo de 0.5 s: su lectura no se cruzaba con la ráfaga y no reproducía la cola del pool; se rehízo sin ese aviso. Queda en los datos para que se vea.
- La ráfaga `primera` de `0de10b5` con un aviso al empezar cada vuelta (640 × 200; la más lenta, 467 ms): con un aviso al empezar cada vuelta, el canal leía al empezar y el aviso de la mitad le llegaba dentro de su intervalo de 0.5 s: su lectura no se cruzaba con la ráfaga y no reproducía la cola del pool; se rehízo sin ese aviso. Queda en los datos para que se vea.

## Datos por conseguir

- **El reparto real de Railway** (cuántos núcleos entrega a 2 workers, el proxy delante): la corrida 1 de staging; hasta entonces el umbral es local.
- **Duración real del ciclo de una mesa y personas por mesa en sábado de quincena:** del piloto (las horas de cada paso del ciclo están en `marca_ciclo`); el informe usa 15 min y 3 personas como cota alta [supuesto].
- **El plazo de candado y los intervalos** (3 s; 0.25 y 0.5 s) se revisan con los 503 `SERVICIO_OCUPADO` y los avisos por segundo del log del piloto.
- **El plazo de la lectura ajena del piso** (2 s [supuesto de la ronda 1 de revisión de T-4.30], holgado frente al p99 de `GET /op/mesas` con la memoria fría de «El costo de `GET /op/mesas` con la memoria fría»): se revisa con la `latencia_ms` de `GET /op/mesas` tras un aviso en el log de acceso del piloto; si una lectura sana pasa de ese plazo, quien espera lee la suya y la base hace dos lecturas.
- **Sentry encendido** [documento: 04 §11, integración de T-4.2; supuesto para staging]: cada `log.exception` cuesta ≈ 1.7 ms más en el bucle (SDK 3.1.0). Aquí `SENTRY_DSN` está vacío y no aplica; las corridas de staging lo miden si hay excepciones.
- **`comandas_pendientes` sin tope** (nota de la integración de T-3.4): las comandas sin servir de una mesa liberada se quedan así para siempre en la base (regla dura 8: ninguna comanda se pierde); desde T-4.78 ya no viajan en `GET /op/comandas`. En esta medición se vio crecer corrida tras corrida hasta que el sembrador las sirvió antes de liberar. Dato por conseguir: cuántas quedan así en el piloto (consulta de G1).

