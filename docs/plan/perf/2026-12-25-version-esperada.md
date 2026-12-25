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

Cada una cambia una línea del código, corre las pruebas de alrededor y la restaura. 53 en total, y todas caen; se nombra una de las que caen.

| Lado | Mutación | Caen | Una de ellas |
|---|---|---|---|
| teléfono | sin tope: repite mientras no coincida | 2 | si la lectura no trae la versión anunciada (cayó en otro worker), repite una vez y no más |
| teléfono | sin azar | 2 | con azar 0.5 repite a los 375 ms: ni antes de 300 ni todos a la vez |
| teléfono | «otra vez» gasta la repetición | 1 | «otra vez» no gasta la repetición: la lectura de verdad todavía puede repetirse |
| teléfono | «otra vez» pierde la versión | 1 | «otra vez» no gasta la repetición: la lectura de verdad todavía puede repetirse |
| teléfono | un cambio más nuevo no quita la repetición | 2 | si es lo último que se anunció, o el aviso de esa versión llega enseguida, no se lee de más |
| teléfono | la repetición vieja ocupa el sitio de la nueva | 1 | la repetición de la versión vieja no ocupa el sitio de la nueva que trajo un latido con una lectura en vuelo |
| teléfono | con lectura en vuelo se queda la versión vieja | 1 | la repetición de la versión vieja no ocupa el sitio de la nueva que espera a la lectura en vuelo |
| teléfono | la lectura no dice qué espera | 15 | si caen en él las dos lecturas, la comanda se ve y suena en menos de medio segundo |
| teléfono | tras un fallo se pierde la versión | 1 | si la lectura falla, la que la reintenta sigue esperando la misma versión |
| teléfono | pintada no avisa al canal | 5 | si trajo algo de antes de lo último que anunció la línea, el canal la repite sola |
| teléfono | pintada no repite | 4 | si trajo algo de antes de lo último que anunció la línea, el canal la repite sola |
| teléfono | pintada con la página oculta deja un temporizador | 1 | con la página oculta no deja nada programado: al volver se lee de todos modos |
| teléfono | comandas sin versión esperada | 6 | si caen en él sólo las comandas, la comanda se ve y suena en menos de medio segundo |
| teléfono | comandas esperan la anunciada y no la de mesas | 1 | las comandas esperan la versión que trajeron las mesas, no la que anunció la línea |
| teléfono | no se comprueba que cuadren | 4 | si su copia es de hace un instante, la repetición ya trae la comanda |
| teléfono | un servidor de antes cuenta como que no cuadra | 1 | con un servidor de antes, que no dice de qué versión son, no se lee de más |
| teléfono | cuadran con W/ en crudo | 1 | el borde debilita el ETag de las mesas y no la versión de las comandas: siguen siendo la misma |
| teléfono | se comparte la lectura que no traía la versión | 1 | un aviso que llega con esa lectura en vuelo hace la suya: no gasta la repetición en una que no lo esperaba |
| teléfono | recargar no dice qué espera | 2 | no pinta algo más viejo que lo que ya se ve, aunque lo conteste el worker atrasado |
| teléfono | recargar no avisa al canal | 2 | si aun así las comandas las contestó una copia de hace un instante, se repite sola |
| teléfono | releer no dice qué espera | 1 | dice con qué versión se quedó la pantalla: un worker atrasado no contesta con una más vieja |
| teléfono | releer no avisa al canal | 1 | si trajo algo de antes de lo último que anunció la línea, el canal la repite sola |
| teléfono | el comensal no manda la esperada | 2 | si la lectura no trae la versión anunciada (cayó en otro worker), repite una vez y no más |
| teléfono | http no manda la cabecera | 4 | si caen en él las dos lecturas, la comanda se ve y suena en menos de medio segundo |
| teléfono | el panel no pasa la esperada | 3 | si caen en él las dos lecturas, la comanda se ve y suena en menos de medio segundo |
| teléfono | la espera mínima no pasa de la puerta | 1 | tests/unit/test_version_esperada.py::test_el_telefono_espera_para_repetir_mas_que_la_puerta_del_servidor |
| teléfono | al apagar no se quita la repetición | 3 | con la página oculta no repite |
| teléfono | se lee con la página oculta o tras detener | 1 | el retroceso entre intentos y la espera del corte masivo no abren nada con la página oculta (c) |
| servidor | sin puerta: toda copia que no es la esperada va a la base | 13 | test_la_puerta_cuenta_desde_que_empezo_a_leerse_la_copia |
| servidor | la versión esperada no se mira | 23 | test_si_la_copia_no_trae_la_version_anunciada_se_lee_la_base |
| servidor | puerta de 0.35 s, mayor que la espera del teléfono | 6 | test_el_telefono_espera_para_repetir_mas_que_la_puerta_del_servidor |
| servidor | puerta por la hora de guardar y no de empezar | 1 | test_una_lectura_en_curso_demasiado_vieja_se_espera_y_despues_se_hace_una_sola |
| servidor | la espera ajena no mira la versión | 1 | test_una_lectura_en_curso_demasiado_vieja_se_espera_y_despues_se_hace_una_sola |
| servidor | leer por la versión invalida la memoria | 3 | test_todos_los_que_esperan_la_misma_version_comparten_una_lectura |
| servidor | se anuncia antes de tener conexión | 2 | test_quien_espera_el_pool_no_se_anuncia_y_no_hace_esperar_a_quien_ya_tiene_conexion |
| servidor | rechaza con la copia de la memoria | 8 | test_un_aparato_recien_autorizado_entra_tambien_diciendo_que_espera |
| servidor | una copia que rechaza cuenta como al día | 1 | test_sus_comandas_dicen_de_que_version_son_aunque_la_copia_de_este_worker_no_lo_tenga |
| servidor | comandas no miran la esperada | 8 | test_si_la_copia_no_trae_la_version_anunciada_se_lee_la_base |
| servidor | comandas no dicen su versión | 14 | test_si_la_copia_no_trae_la_version_anunciada_se_lee_la_base |
| servidor | comandas repiten la esperada en vez de la suya | 8 | test_la_puerta_cuenta_desde_que_empezo_a_leerse_la_copia |
| servidor | comparar con W/ | 4 | test_la_copia_que_ya_es_la_esperada_no_se_vuelve_a_leer |
| servidor | cabecera sin comprobar la forma | 17 | test_lo_que_no_tiene_forma_de_version_cuenta_como_si_no_viniera |
| servidor | cabecera con match en vez de fullmatch | 2 | test_lo_que_no_tiene_forma_de_version_cuenta_como_si_no_viniera |
| servidor | el piso no pasa la esperada | 4 | test_si_la_copia_no_trae_la_version_anunciada_se_lee_la_base |
| servidor | el comensal no mira la esperada | 4 | test_si_la_copia_no_trae_la_version_anunciada_se_lee_la_base |
| servidor | una foto vieja pisa a la más nueva | 1 | test_la_lectura_que_empezo_antes_y_termina_al_final_no_pisa_a_la_mas_nueva |
| servidor | no reintenta la lectura del reparto que falló | 6 | test_si_la_lectura_del_aviso_falla_una_vez_el_cambio_sale_igual |
| servidor | la reintenta sin fin | 2 | test_si_la_lectura_del_aviso_falla_siempre_hay_un_solo_reintento |
| servidor | el aviso que llega durante la lectura fallida no estrena su reintento | 1 | test_el_aviso_que_llega_durante_otra_lectura_estrena_su_reintento[la-primera] |
| servidor | el aviso que llega durante un reintento fallido se pierde | 1 | test_el_aviso_que_llega_durante_otra_lectura_estrena_su_reintento[el-reintento-fallido] |
| servidor | una lectura buena no olvida el fallo anterior | 1 | test_el_aviso_que_llega_durante_otra_lectura_estrena_su_reintento[el-reintento-bueno] |
| teléfono | no pinta ni suena si las mesas y las comandas no cuadran | 3 | unas comandas más nuevas que las mesas se ven y suenan a la primera, y una sola vez |
| teléfono | el latido con otra versión no lee | 6 | si la repetición tampoco la trae, el siguiente latido con esa versión vuelve a leer |

## Cómo se repite

La base se siembra con `scripts/sembrar_carga.py` y la API se arranca con `pruebas/carga/instrumentada.py` (skill `/carga`). El manifiesto lleva credenciales de prueba y no se guarda aquí. Para el «antes», la API sale de un `git worktree` en `0bdb8b5` (`CARGA_RAIZ`) y los robots de `lib/` son los de ese commit con la medida por contenido añadida. El teléfono de antes contra el servidor nuevo es `CARGA_TELEFONO_DE_ANTES=1`.
