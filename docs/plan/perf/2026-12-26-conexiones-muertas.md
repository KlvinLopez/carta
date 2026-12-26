# Conexiones a la base que mueren sin avisar (T-4.94)

26 de diciembre de 2026. **Lo escribe `2026-12-26-conexiones-muertas/informe.py`: no se edita a mano.** Medido en una máquina de 4 núcleos con PostgreSQL 16.16; `master` es `2ff184b`.

## En corto

Una conexión con la base puede morir sin que nadie avise: el equipo de la base se cae, o algo en medio deja de reenviar. Hasta hoy el servidor la esperaba para siempre.

- **Mueren todas a la vez y la base sigue bien:** el teléfono ve el cambio en 0.3 s (mediana) y el último en 0.4 s. Con `master`, 33.8 s y 50.2 s.
- **Un worker muere con una mesa tomada:** la base la suelta en 11 s. Con `master` seguía tomada cuando se dejó de mirar.
- **Con la base parada 120 s** se abren menos conexiones que antes: 60 frente a 228.
- **No corta lo lento a propósito:** la sentencia legítima más larga, con 30,000 comensales de historial y la máquina a tope, tarda 0.3 s de 10 (reporte semanal, 92 días).

## 1. Cómo se reproduce

De dos maneras, y ninguna le pide a la base que cierre (`pg_terminate_backend` avisa, y ése no es el caso):

- **Un cable que deja de reenviar** (`tests/cable_pruebas.py`): la API habla con la base por un intermediario que un día calla. TCP sigue contestando, así que para el sistema operativo las dos conexiones están sanas. Corre siempre, también en la CI.
- **La red tira los paquetes** (`tests/iptables_pruebas.py`): reglas `DROP` con los dos puertos de cada conexión de la prueba, que se quitan al terminar aunque falle. Pide ser root: corre a mano (`PONER_REGLAS_DE_IPTABLES=si uv run pytest -m red tests/red`) y en la CI sale contada como `deselected`.

## 2. Mueren todas las conexiones y la base sigue bien

`latidos.mjs … mueren telefonos`: 300 teléfonos con su línea abierta. Las conexiones de los dos workers mueren calladas y después cambia la mesa.

| Servidor | Líneas que avisan del cambio | Avisan en (mediana) | Teléfonos que lo ven | Mediana | El último | Lecturas que fallan |
| --- | --- | --- | --- | --- | --- | --- |
| `master` | 0 de 300 | — | 300 de 300 | 33.8 s | 50.2 s | 10 |
| **T-4.94** | 300 de 300 | 0.2 s | 300 de 300 | 0.3 s | 0.4 s | 0 |

El primero que pide se lleva el golpe: espera 2 s (la comprobación del pool) y la petición sigue con otra conexión, sin error. Las que nacieron antes que ésa se tiran también.

## 3. La base parada 120 s

| Servidor | Conexiones que se encuentra PostgreSQL | Esperando a la vez en la API | Lecturas que fallan | Ven el cambio al volver (mediana) | El último |
| --- | --- | --- | --- | --- | --- |
| `master` | 228 | 42 | 1,456 de 1,784 | 8.5 s | 9.9 s |
| **T-4.94** | 60 | 4 | 1,430 de 1,800 | 7.6 s | 9.9 s |

Descubrir pronto que una conexión murió lleva a abrir otra, y con la base parada eso sería una por petición. Por eso, tras un silencio, cada worker prueba de una en una; las demás peticiones esperan lo que diga ésa.

## 4. Un worker muere con la mesa tomada

El worker desaparece con una transacción abierta y otra persona quiere escribir en la misma mesa. Se miró 45 s, con las dos maneras de la sección 1; en la tabla, la que más tardó de las dos.

| El worker muere… | `master`: la mesa se suelta | T-4.94: la mesa se suelta |
| --- | --- | --- |
| Entre dos sentencias | sigue tomada a los 45 s | **9.8 s** |
| Con una sentencia corriendo | sigue tomada a los 45 s | **10.8 s** |
| Esperando la mesa | sigue tomada a los 45 s | **10.6 s** |

Mientras tanto, esto recibe quien escribe en esa mesa:

| El worker muere… | Comensal, `master` | Comensal, T-4.94 | Personal, `master` | Personal, T-4.94 |
| --- | --- | --- | --- | --- |
| Entre dos sentencias | 503 `SERVICIO_OCUPADO`, 3 s | 503 `SERVICIO_OCUPADO`, 3 s | sin respuesta a los 45 s | 201, 9.7 s |
| Con una sentencia corriendo | 503 `SERVICIO_OCUPADO`, 3 s | 503 `SERVICIO_OCUPADO`, 3 s | sin respuesta a los 45 s | 503 `SERVICIO_OCUPADO`, 10.1 s |
| Esperando la mesa | 503 `SERVICIO_OCUPADO`, 3 s | 503 `SERVICIO_OCUPADO`, 3 s | sin respuesta a los 45 s | 201, 9.9 s |

- El **comensal** no cambia: su escritura espera la mesa 3 s y recibe un 503 (`orden.con_plazo_de_candado`).
- El **personal** esperaba sin límite. Ahora entra en cuanto la base suelta la mesa, o recibe un 503 a los 10 s. Su pantalla dice «No sabemos si se aplicó. Revisa la mesa antes de repetirlo.», que vale para los dos casos.

Con `master`, la base no se enteraba hasta que lo hiciera el sistema operativo: con los valores de esta máquina, ≈ 2.2 h (`tcp_keepalive_time` + `intvl` × `probes`). Es una cuenta, no una medida.

## 5. Muere al confirmar

Nadie sabe si la base confirmó: la respuesta se perdió. Sale **500 `BASE_NO_DISPONIBLE`**, nunca un 4xx ni «no se hizo», y el teléfono repite con su `Idempotency-Key`. Se prueba en los dos casos, con la base que confirmó y con la que no se enteró: después de repetir hay una comanda, no dos ni ninguna (`test_muere_al_confirmar_y_el_telefono_repite_con_su_clave`).

**Una lectura es un 503 con `Retry-After`; una escritura, un 500 sin él.** Un 503 le dice al panel que no se aplicó nada; si se perdió la conexión en una escritura, eso no se sabe. El 500 es además lo que ya contestaba `master`, así que ninguna pantalla abierta con el código de antes cambia. `frontend/src/compartido/sin-base.test.tsx` pasa esa respuesta por los clientes de verdad: el comensal la reintenta con la misma clave, «Cambiarme a esta mesa» repite el mismo intento, el personal lee «No sabemos si se aplicó», y el PIN y el correo del panel no la dan por no hecha. Lleva su control: con un 503, esas dos pantallas sí.

**Lo contrario, con el plazo nuevo de 10 s:** una sentencia cortada es 503 `SERVICIO_OCUPADO`, y la base la deshizo. Diría mal «no se hizo» si la ruta ya hubiera confirmado y sólo leyera algo para su respuesta. Se siguieron hasta el final las que el panel lee así (el alta y el PIN de una persona, aceptar y rechazar el correo, la baja y volver a abrir) y ninguna usa la base después de confirmar. Aprobar un aparato sí la usaba: el dueño habría leído un error con el aparato ya autorizado. Ahora arma su respuesta antes. `tests/integration/test_nada_tras_confirmar.py` lo vigila.

## 6. Lo que no se corta

Los plazos de cada quien, y quién usa la base sin llevarlos, están en [`02_Arquitectura_v1.md` §10.4](../02_Arquitectura_v1.md), y `tests/unit/test_plazos_de_la_base.py` los compara con el código. Las migraciones no los llevan (`tests/integration/test_plazos_de_las_migraciones.py`): su plazo es de 5 min por sentencia. Tampoco el respaldo ni la restauración, que usan `pg_dump` y `psql`, ni `reporte_semanal.py` y `fotos_sin_dueno.py`, que ya traían el suyo. Sí los llevan la semilla y la siembra de carga, que usan `async_session`.

**Las sentencias legítimas más largas.** Base de 158 MB, que cabe entera en memoria, con 30,000 comensales, 90,000 platillos pedidos y 11,000 mesas de historial, cada trabajo con todo lo que puede llegar a tener atrasado. «A tope» es con 8 procesos dando vueltas en 4 núcleos: mientras corrían las sentencias, ellos ocuparon 3.5 núcleos y PostgreSQL 0.3.

| Qué | Sentencias | La más larga, máquina quieta | La más larga, a tope | Lo más callada una transacción, a tope | Entero, a tope |
| --- | --- | --- | --- | --- | --- |
| reporte semanal, 92 días | 6 | 65 ms | 349 ms | 22 ms | 0.7 s |
| resumen del panel, 92 días | 4 | 84 ms | 112 ms | 3 ms | 0.1 s |
| purga de visitas de la analítica | 122 | 28 ms | 47 ms | 1 ms | 1.9 s |
| cerrar mesas huérfanas | 9 | 24 ms | 33 ms | 7 ms | 0.1 s |
| purga de solicitudes | 42 | 9 ms | 23 ms | 4 ms | 0.4 s |
| purga de idempotencia | 31 | 8 ms | 16 ms | 0 ms | 0.3 s |
| purga de lotes de la analítica | 121 | 11 ms | 16 ms | 0 ms | 1.2 s |
| purga de conteos de la analítica | 380 | 7 ms | 13 ms | 0 ms | 1.4 s |
| confirmar 1,000 platillos | 1029 | 6 ms | 10 ms | 50 ms | 0.6 s |
| revisión de G1 | 1 | 5 ms | 10 ms | 0 ms | 0.0 s |
| borrado de fotos sin uso | 150 | 8 ms | 9 ms | 5 ms | 0.3 s |
| purga de pases de aparato | 13 | 3 ms | 7 ms | 1 ms | 0.1 s |
| mesas liberadas sin cobrar | 2 | 2 ms | 7 ms | 2 ms | 0.0 s |
| baja del restaurante | 12 | 5 ms | 7 ms | 1 ms | 0.1 s |
| purga de importaciones | 24 | 2 ms | 6 ms | 0 ms | 0.1 s |
| CSV de la carta | 1 | 9 ms | 6 ms | 35 ms | 0.1 s |
| volver a abrir | 8 | 2 ms | 6 ms | 1 ms | 0.0 s |
| purga de comprobaciones de correo | 13 | 3 ms | 4 ms | 1 ms | 0.1 s |
| purga de códigos de aparato | 13 | 3 ms | 4 ms | 2 ms | 0.1 s |
| purga de teléfonos del dueño | 4 | 1 ms | 3 ms | 1 ms | 0.0 s |
| aparatos sin recoger | 1 | 1 ms | 1 ms | 0 ms | 0.0 s |
| purga de avisos del personal | 1 | 1 ms | 1 ms | 0 ms | 0.0 s |

La más larga ocupa 3% de los 10 s, y la transacción que más calla (confirmar 1,000 platillos, 50 ms), 0.5% de los suyos. Ningún servicio necesita un plazo propio más largo. Quien ya se ponía uno más corto lo sigue ganando, porque `SET LOCAL` manda dentro de su transacción.

**Con la carga de T-4.4** (15 restaurantes en «sábado»), cuánto se acerca cada espera a su plazo:

| Espera | Plazo | Cuántas | La más larga | Cuántas, a tope | La más larga, a tope |
| --- | --- | --- | --- | --- | --- |
| `BEGIN`, `ROLLBACK` y la comprobación del pool | 2 s | 78,798 | 227 ms | 66,367 | 1,782 ms |
| Las demás sentencias | 10 s | 101,589 | 218 ms | 100,921 | 1,976 ms |
| Una transacción abierta sin pedir nada | 10 s | 147,319 | 245 ms | 139,056 | 2,074 ms |

A tope, con otros 8 procesos dando vueltas, la carga ocupó 3.5 núcleos, la API 0.4 y PostgreSQL 0.1.

**Cuándo volver a mirar los 10 s de una transacción callada:** si en staging o en el piloto alguna pasa de 5 s, o si se corta una sola sin que haya habido un corte de red. El registro lo dice con dos renglones: «una transacción pasó N s sin pedirle nada a la base», que sale desde los 5 s y no corta nada, y «la base cortó una transacción que llevaba N s sin pedirle nada».

**A tope, lo que contesta al instante llegó a 1.8 s de los 2 de su plazo.** En otra corrida igual, con la primera versión de esta tarea, llegó a 2.4 s y tampoco se soltó ninguna conexión (`salidas/margen-a-tope-5137df1.json`). Lo lento no es la base sino el worker, que lee tarde una respuesta que ya había llegado. Para eso, al vencer un plazo se dan 10 vueltas más del bucle antes de dar la conexión por muerta (`test_un_worker_atascado_no_mata_conexiones_sanas`; la que no contesta nunca se suelta igual, `test_un_worker_atascado_si_suelta_la_que_no_contesto_nunca`). En las 4 corridas con T-4.94, éstas y las de la sección 7, no hubo ninguna conexión suelta ni ninguna sentencia cortada.

**Una base viva que se detiene unos segundos puede perder alguna petición.** 15 clientes hacen transacciones cortas durante 30 s, con una pausa cada 5 (`pausas.py`, 3 corridas). Con `master`, quien estaba en medio sólo tardaba. Ahora se suelta la conexión de quien esperaba un `BEGIN` o un `ROLLBACK` más de 2 s, y esa petición recibe un error:

| Cada pausa dura | Fallan, `master` | De | Fallan, **T-4.94** | De |
| --- | --- | --- | --- | --- |
| 1.5 s | 0, 0, 0 | 9,846 | 0, 0, 0 | 9,550 |
| 2.5 s | 0, 0, 0 | 7,461 | 0, 0, 0 | 7,342 |
| 4 s | 0, 0, 0 | 4,187 | 0, 5, 0 | 4,142 |

Sacar `BEGIN` de lo que se contesta al instante lo evitaría, y no se hace: la comprobación del pool también empieza con un `BEGIN`, y una conexión muerta tardaría 12 s en notarse, más que los 3 s de `/ready`.

**Lo que los 10 s no cortan:** un `COMMIT`, y un lote, donde cuenta cada fila por separado. Una base viva que tarde más de 12 s en uno de los dos se daría por muerta, con el error de la sección 5. Hoy no pasa: nada se deja para comprobarlo al confirmar, y una migración que lo haga pone en rojo `tests/integration/test_plazos_de_las_migraciones.py`.

## 7. La carga normal no empeora

`carga.mjs --escenario sabado`, 15 restaurantes, 240 s, alternando los dos servidores; entre ellos sólo cambia esta tarea (`5137df1` sobre `2ff184b`). Aquí van las dos corridas de cada uno porque se comparan por pares, y la diferencia entre dos iguales dice cuánto es ruido. En las secciones 2 y 3 la distancia es de varias veces, y va sólo la segunda, hecha con el código que se entrega.

| Servidor | Corrida | Peticiones | 5xx o red | Lectura, p95 | Escritura, p95 | El comensal ve el cambio, p95 | CPU de la API (2 núcleos) | CPU de PostgreSQL (1 núcleo) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `master` | 1 | 15,991 | 0 | 28 ms | 44 ms | 243 ms | 22.4 % | 8.2 % |
| `master` | 2 | 15,927 | 0 | 28 ms | 45 ms | 242 ms | 20.8 % | 7.2 % |
| **T-4.94** | 1 | 15,345 | 0 | 27 ms | 43 ms | 243 ms | 21.1 % | 7.4 % |
| **T-4.94** | 2 | 16,204 | 0 | 32 ms | 51 ms | 242 ms | 22.6 % | 8.1 % |

**Con la máquina ahogada** (8 procesos dando vueltas) el servidor se queda sin conexiones libres y contesta 503, como ya hacía. Si cada transacción retiene más su conexión, ahí se ve. 3 corridas de cada uno, alternadas (en la tabla, de menor a mayor), y una regla escrita antes de ver los números: uno sale peor si la peor corrida de `master` es mejor que la mejor suya, en los 503 o en el p95 de escritura.

| Servidor | Peticiones | Fallan con 503 | Lectura, p95 | Escritura, p95 | El comensal ve el cambio, p95 |
| --- | --- | --- | --- | --- | --- |
| `master` | 11,241, 12,043, 12,444 | 26, 27, 35 | 1.9, 2.4, 2.6 s | 3.6, 3.9, 4.2 s | 13.1, 14.3, 14.7 s |
| **T-4.94** | 12,065, 12,602, 12,887 | 0, 17, 33 | 1.6, 1.8, 2.0 s | 2.9, 3.5, 3.8 s | 7.1, 13.7, 14.4 s |
| Con un temporizador por viaje | 11,113, 11,692, 11,744 | 40, 62, 77 | 2.3, 2.3, 2.6 s | 3.9, 4.4, 4.7 s | 12.4, 15.2, 17.8 s |

**T-4.94 se cruza con `master` en las dos medidas: no se demuestra ninguna diferencia.** Con un temporizador por viaje, que era su primera versión, sale peor que `master` en los 503. Estas 9 corridas se hicieron para elegir entre las dos versiones, con una copia de cada una; la que se entrega lleva retoques posteriores, y lo que cuesta está en la tabla que sigue.

**Cuánto retiene una conexión cada transacción**, medido solo (`costo.py`: tres sentencias, mediana de 9 vueltas de 5,000, alternadas):

| Fase | `master` | **T-4.94** | Con un temporizador por viaje |
| --- | --- | --- | --- |
| Sacarla del pool (la comprueba, tres viajes) | 224 µs | 230 µs | 242 µs |
| `BEGIN` y la primera sentencia | 198 µs | 202 µs | 212 µs |
| Otras dos sentencias | 250 µs | 252 µs | 257 µs |
| `COMMIT` y devolverla | 129 µs | 132 µs | 135 µs |
| **Todo, de reloj** | 801 µs | 818 µs | 842 µs |
| Procesador del worker | 702 µs | 716 µs | 742 µs |

Por eso hay una alarma por conexión: cada viaje sólo anota a qué hora vence. Quedan 17 µs más que con `master` por transacción.

## 8. El candado de la vigilancia de comandas

Un solo worker revisa las comandas sin atender: el que tiene un candado de la base, en una conexión que calla entre una vuelta y la siguiente. Si ese worker desaparecía, nadie más revisaba hasta que el sistema operativo de la base se enterara. Ahora la base suelta el candado cuando esa conexión lleva 15 min callada (`idle_session_timeout`, sólo en ella) y otro worker lo toma en su vuelta siguiente: en el peor caso, 20 min.

**Por qué 15.** Con menos de lo que calla un worker sano, la base se lo quitaría en plena revisión y la misma comanda avisaría dos veces (reproducido con plazos cortos en `test_con_un_plazo_menor_que_la_revision_la_misma_comanda_suena_dos_veces`). Lo más que calla, con cada paso agotando su plazo:

| Término | Lo más que tarda |
| --- | --- |
| los avisos de G1 | 94 s |
| el correo que ya iba en camino al vencer la ronda | 10 s |
| la lista de respaldos en R2 | 25 s |
| el correo de los respaldos | 10 s |
| las fotos sin uso | 107 s |
| las dos purgas de importaciones | 97 s |
| la pausa hasta la vuelta siguiente | 30 s |
| los 11 pasos que van antes de G1 | 187 s |

Suma 560 s (9.3 min): caben 1.6 veces. `tests/vuelta_de_g1.py` hace la cuenta con las constantes del código, y la prueba falla si deja de caber 1.25 veces [supuesto]. **Lo que no tiene plazo propio:** las purgas que borran por lotes repiten hasta terminar, y la cuenta les da una sentencia a cada una. En la sección 6 la que más tarda entera es de 1.9 s.

No hay otro candado que se retenga entre vueltas. La escucha de los avisos también es una conexión larga, pero no retiene nada y se comprueba cada 5 s.

## 9. PostgreSQL 18

Producción corre la 18 y esto se midió con la 16. Los nombres y lo que hace cada ajuste se leyeron en su documentación el 26 de diciembre de 2026: [`statement_timeout`, `idle_in_transaction_session_timeout` e `idle_session_timeout`](https://www.postgresql.org/docs/18/runtime-config-client.html), y [`tcp_keepalives_*` y `tcp_user_timeout`](https://www.postgresql.org/docs/18/runtime-config-connection.html). Existen todos con el mismo significado y los puede poner cada conexión. Que además se comporten igual lo dirá staging.

## 10. Las pruebas

**Con el código de `master`**, 45 en rojo (`mutaciones.py antes`). Las que pasan también antes vigilan que no se corte lo que ya iba bien.

| Pruebas | En rojo | Pasan |
| --- | --- | --- |
| el pool: guardada y a mitad de una sentencia | 3 | 0 |
| el pool: al confirmar | 2 | 0 |
| la mesa tomada y lo que tarda | 2 | 0 |
| quien calla con la mesa tomada | 1 | 0 |
| qué se contesta a cada fallo de la base | 9 | 7 |
| la base parada y `/ready` | 2 | 0 |
| cada forma de usar el pool, 1 | 4 | 0 |
| cada forma de usar el pool, 2 | 4 | 0 |
| la que sobra, con el pool lleno | 1 | 0 |
| lo demás del pool | 3 | 0 |
| entrar con el PIN | 2 | 1 |
| aprobar un aparato | 1 | 0 |
| la escucha, G1 y el comando previo | 11 | 3 |

**Rompiendo el arreglo**, cada mutación la nota al menos una prueba (`mutaciones.py rotos`):

| Qué se rompió | En rojo | Pasan |
| --- | --- | --- |
| sin plazo: la alarma no suena | 4 | 0 |
| la que venció vuelve al pool | 1 | 1 |
| la escucha, con el plazo de una petición mientras escucha | 1 | 0 |
| un 409 cuando muere al confirmar | 2 | 1 |
| quien usa la base no está en la lista | 4 | 18 |
| muere al confirmar y dice SERVICIO_OCUPADO, que el panel lee como «no se hizo» | 2 | 1 |
| muere al confirmar y sale 503, que el panel lee como «no se aplicó nada» | 3 | 1 |
| la base no suelta la mesa de quien murió | 1 | 0 |
| la base no corta lo que tarda | 1 | 0 |
| con la base parada, cada petición abre la suya | 1 | 0 |
| quien prueba se va y nadie más puede probar | 1 | 0 |
| un worker atascado mata conexiones sanas | 1 | 1 |
| un viaje corto espera la alarma de uno largo | 1 | 8 |
| un `ROLLBACK` espera la alarma de la sentencia de antes | 1 | 1 |
| con la conexión en el pool, la alarma se repite | 1 | 0 |
| la que ya sonó no se vuelve a poner | 3 | 6 |
| al cerrar la conexión, la alarma se queda puesta | 1 | 1 |
| la alarma de un viaje corta el siguiente | 3 | 6 |
| las vueltas de gracia se cuentan desde que suena la alarma | 1 | 0 |
| quien usa una conexión ocupada le quita el plazo al primero | 1 | 0 |
| una transacción que calla demasiado no se anota | 1 | 0 |
| pedir los avisos, sin plazo | 3 | 0 |
| la escucha reintenta sin contar el intento | 1 | 0 |
| la base conserva el candado de G1 de un worker que ya no existe | 3 | 0 |
| el candado de G1 aguanta menos que la vuelta más larga | 1 | 0 |
| ese plazo, también a las del pool | 1 | 0 |
| el comando previo, sin plazo | 1 | 0 |
| las migraciones, con el motor de la aplicación | 1 | 1 |
| la base corta a quien calla y el registro no dice por qué | 1 | 0 |
| una sentencia cortada a los 10 s no llega a Sentry | 1 | 15 |
| el alta de una persona relee la base después de confirmar | 1 | 7 |
| con el pool lleno, la que sobra se cierra sin plazo | 1 | 0 |
| entrar con el PIN espera un hash con la transacción abierta | 2 | 1 |
| aprobar un aparato lee su respuesta después de confirmar | 1 | 0 |
| una migración deja algo para el momento de confirmar | 1 | 0 |
| el despliegue sigue sin saber qué hay en la base | 1 | 0 |
| el `BEGIN` de la comprobación del pool, con el plazo de una sentencia | 1 | 0 |
| tras un silencio, el pool se despide de cada muerta | 1 | 0 |
| que la base no conteste al conectar no cuenta como silencio | 1 | 0 |
| quien se cansa de esperar arrastra a los demás | 1 | 4 |
| si quien prueba se va, prueban todos | 1 | 4 |
| una prueba buena no abre la puerta | 1 | 4 |
| que la base diga que no tampoco la abre | 1 | 4 |
| un puerto cerrado llega sin traducir | 1 | 4 |
| pedir el candado de G1, sin plazo | 1 | 0 |
| el registro no dice que faltaba la base | 2 | 0 |
| las conexiones del pool, sin *keepalives* | 1 | 0 |
| alguien abre una conexión con otro nombre | 1 | 21 |
| alguien se quita el plazo en minúsculas y sin espacios | 1 | 21 |
| la guía manda restaurar sin reiniciar antes la `api` | 1 | 0 |

**Con `iptables`, a mano:** 4 pasan y no queda ninguna regla.

## 11. Lo que no se midió y lo que queda

- **PostgreSQL 18 de verdad**, y la red y el disco de Railway. Una lectura que tenga que ir al disco tarda más que aquí.
- **Si todos los que esperan se van antes de 2 s,** el worker no se entera de que la base calla y las conexiones crecen como con `master`: con 15 clientes que se van a los 1 s y vuelven, y la base parada 20 s, se abren 280 (`master`, 280). Si esperan, 9. No se conoce ningún camino del producto que lo haga.
- **Las horas que tarda el sistema operativo** en enterarse solo: es la cuenta de la sección 4.
- **Los plazos son un juicio [supuesto]**, acotado por lo medido: 2 s para lo que se contesta al instante, menos que los 3 s de `/ready`; 10 s por sentencia, más que los 6 s que puede esperar una escritura del comensal; 12 s para dar por muerta a una base que no contesta. El dato que falta es cuánto tardan en producción: si alguno se queda corto se verá en Sentry («plazo de sentencia vencido») y en el registro («la base cortó una transacción…»).
- **Una migración que muere callada** a mitad de su transacción retiene sus candados hasta que se entere el sistema operativo. No se tocó `migrations/`. Se arregla con `idle_in_transaction_session_timeout` en `env.py`.
- **La conexión del candado de la sección 8 no lleva *keepalives***: con ellos, un worker cuyo equipo desaparece soltaría el candado en ≈ 60 s en vez de 15 min. No ayudan si lo de en medio sigue contestando a TCP.

## 12. Cómo se repite

Lo que tarda cada guion es aproximado, en esta máquina.

```bash
# La primera corrida de latidos.mjs está en salidas/, sin «corrida-2» en el nombre.
D=docs/plan/perf/2026-12-26-conexiones-muertas
SALIDAS=$D/salidas node docs/plan/perf/2026-12-25-linea-callada/latidos.mjs <ahora|commit-2ff184b> <mueren|120> telefonos   # CORRIDA=2 la segunda vez
uv run python $D/momentos.py <antes|ahora> <mudo|drop>      # drop, como root
uv run python $D/sentencias.py <quieta|cargada>             # 3 a 5 min
uv run python $D/costo.py                                   # 4 min, sin nada más corriendo
DATABASE_URL=…/carta_carga_<algo> sh $D/carga.sh <manifiesto.json> <carpeta temporal>   # 85 min, igual; SOLO="<corrida> …" repite sólo ésas
uv run python $D/pausas.py                                  # 10 min, igual
uv run python $D/mutaciones.py <antes|rotos>
PONER_REGLAS_DE_IPTABLES=si uv run pytest -m red tests/red -q -rA | grep -E '^(PASSED|FAILED|ERROR)' > $D/salidas/red.txt   # como root
uv run python $D/informe.py
```
