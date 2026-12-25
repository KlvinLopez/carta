# La lectura dice qué versión espera (T-4.87)

Escrito por [`2026-12-25-version-esperada/informe.mjs`](2026-12-25-version-esperada/informe.mjs) con las corridas de [`salidas/`](2026-12-25-version-esperada/salidas/). El «antes» es `master` en `0bdb8b5` y el «después», la rama de la tarea. Todo se midió el 25 de diciembre de 2026 en el contenedor de la sesión: dos workers de uvicorn en los núcleos 0 y 1, los robots en el 2 y PostgreSQL 16 sin fijar. **No es Railway:** sirve para comparar el antes y el después.

## Con un worker atrasado 700 ms, en el navegador

Los pasos nuevos de `verificar-eventos.mjs` y `verificar-personal.mjs`, tal como salieron con el código de antes. El paso L se repitió en la sesión con el guion corregido: en la CI le faltaba un toque en la pantalla y sin él ningún navegador deja sonar, así que su «sonar» no decía nada.

- CI, Chromium: un cambio se ve en menos de 5 s aunque el otro worker, atrasado, conteste todas las lecturas (en su memoria 200, visto true a los 25064 ms, lecturas a los 10, 316, 25010 ms)
- CI, Chromium: un cambio que pasó con la app oculta se ve en menos de 5 s al volver, aunque conteste el otro worker, atrasado (en su memoria 200, visto true a los 25045 ms, lecturas a los 3, 21, 332, 25020 ms)
- CI, WebKit: un cambio se ve en menos de 5 s aunque el otro worker, atrasado, conteste todas las lecturas (en su memoria 200, visto true a los 25069 ms, lecturas a los 9, 313, 25009 ms)
- CI, WebKit: un cambio que pasó con la app oculta se ve en menos de 5 s al volver, aunque conteste el otro worker, atrasado (en su memoria 200, visto true a los 25033 ms, lecturas a los 3, 15, 320, 25016 ms)
- En la sesión, Chromium: L. con el otro worker atrasado, una comanda nueva se ve y suena en menos de 5 s ([las dos lecturas | sólo comandas] [{"enMemoria":200,"ver":25169,"sonar":25171},{"enMemoria":200,"ver":null,"sonar":null}])

El plazo es de 5 s (AC-40.2 y AC-13.4). `null` es que no pasó en los 30 s que espera el guion. Con el código nuevo los tres pasos salen en verde en los dos motores.

## Una sala llena

Escenario `sabado`: 1 restaurante, 40 mesas, 3 por mesa, 6 pantallas del personal, 60 s de medida tras 25 s de calentar. «A la base por no traer la versión» son las lecturas que este cambio añade: la copia del worker era vigente y no era la esperada.

| Corrida | Peticiones | Errores | CPU de la API (2 núcleos) | Peor tramo de 5 s | PostgreSQL (1 núcleo) | Lecturas del piso | … a la base por no traer la versión | Lecturas de la mesa | … a la base por no traer la versión | Sentencias SQL |
|---|---|---|---|---|---|---|---|---|---|---|
| Antes | 3,335 | 0 | 31.9 % | 44.8 % | 12.7 % | 1,507 | 0 | 884 | 0 | 19,487 |
| Antes | 3,181 | 0 | 29.2 % | 38.3 % | 11.9 % | 1,448 | 0 | 820 | 0 | 18,164 |
| Después | 3,338 | 1: POST p_ver → 0 | 31.3 % | 41.9 % | 13 % | 1,492 | 6 | 920 | 0 | 19,222 |
| Después | 3,405 | 0 | 29.5 % | 42.1 % | 12.3 % | 1,564 | 4 | 908 | 0 | 19,105 |
| Servidor nuevo, teléfono de antes | 3,385 | 0 | 31.8 % | 43.5 % | 13.1 % | 1,468 | 0 | 918 | 0 | 20,085 |

En las corridas de «Después», las lecturas que fueron a la base por esto son 10 de 3,056 (0.3 %) del piso y 0 de 1,828 (0 %) de la mesa.

Un «→ 0» es una petición sin respuesta; de ésa no quedó el código. Lo más probable es el fallo del robot que sí se comprobó con `corte.mjs`: reutilizar una conexión justo cuando uvicorn la cierra por llevar 5 s quieta. Reutilizándolas, 44 fallos en 24 ráfagas, todos `ECONNRESET` en una conexión reutilizada; con conexiones nuevas, 0 en 24.

**Cuánto tarda otro comensal en ver lo que alguien agregó**, mirando si ya lo tiene en su pantalla y no sólo si leyó:

| Corrida | Cambios vistos | p50 | p95 | p99 | El peor | Sin verse en 60 s |
|---|---|---|---|---|---|---|
| Antes | 474 | 47.1 ms | 259.1 ms | 353.2 ms | 461.6 ms | 0 |
| Antes | 440 | 44.6 ms | 248 ms | 375.1 ms | 459.5 ms | 0 |
| Después | 516 | 43.5 ms | 253.4 ms | 278.8 ms | 404.9 ms | 0 |
| Después | 518 | 42.8 ms | 255.4 ms | 299.9 ms | 341.2 ms | 0 |
| Servidor nuevo, teléfono de antes | 518 | 43.8 ms | 256.6 ms | 272.7 ms | 325.1 ms | 0 |

## Un corte masivo

Escenario `lineas`: un `SIGHUP` al maestro de uvicorn reemplaza los dos workers, como un despliegue, y todas las líneas se caen y vuelven con la memoria vacía.

| Corrida | Líneas abiertas | Todas de vuelta | Errores | Lecturas de la mesa | La lectura más lenta | Conexiones tomadas a la vez por un worker | Peor tramo de 5 s de CPU |
|---|---|---|---|---|---|---|---|
| Antes | 242 | 21 s | 0 | 517 | 928 ms | 20 | 56.4 % |
| Después | 242 | 21 s | 0 | 487 | 942.1 ms | 20 | 55.2 % |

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

## Cómo se repite

La base se siembra con `scripts/sembrar_carga.py` y la API se arranca con `pruebas/carga/instrumentada.py` (skill `/carga`). El manifiesto lleva credenciales de prueba y no se guarda aquí. Para el «antes», la API sale de un `git worktree` en `0bdb8b5` (`CARGA_RAIZ`) y los robots de `lib/` son los de ese commit con la medida por contenido añadida. El teléfono de antes contra el servidor nuevo es `CARGA_TELEFONO_DE_ANTES=1`.
