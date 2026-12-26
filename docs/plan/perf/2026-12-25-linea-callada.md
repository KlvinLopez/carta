# La línea que se queda callada (T-4.89, AC-40.13)

> Generado por [`2026-12-25-linea-callada/informe.mjs`](2026-12-25-linea-callada/informe.mjs) con lo que hay en `salidas/`. Todo se midió en local, en un contenedor de 4 núcleos con PostgreSQL 16.16: sin Cloudflare, sin Railway y sin un teléfono de verdad. El encargo, con lo que midió la maestra B antes de empezar, está en [04 §8, T-4.89](../04_Fases_y_Tareas.md).

## En corto

- Una línea que deja de traer datos sin cerrarse ya no deja la pantalla vieja: a los 40 s sin ningún mensaje, el teléfono la cierra, lee y abre otra.
- Hasta 250 líneas por worker, el peor caso para ver un cambio es de unos 45 s. **Con más líneas crece, porque la espera al azar crece:** 60 s con 1,000 y 80 s con 2,000.
- Con el servidor sano, el silencio más largo que vio una línea fue de 26.9 s: quedan 13.1 s de margen.
- **El servidor también cambió:** el latido leía el estado antes de salir, sin plazo. Con la base 30 s sin contestar, 172 de 300 líneas callaban más de 40 s, y con 120 s, 300: los teléfonos volvían a abrir y a leer a la vez. Ahora espera 5 s y sale sin versión: ninguna pasa del plazo.
- **Queda un caso sin arreglar,** y sigue en su propia tarea: si las conexiones con la base mueren sin cerrarse, el worker deja de avisar de los cambios y el teléfono los ve por su lectura de respaldo: aquí, la mitad en 33.7 s.

## En el navegador

Un intermediario deja pasar el primer latido y después calla la línea sin cerrarla. Entonces cambia algo: se sienta otra persona o entra una comanda. Son los pasos 19 y 20 de `verificar-eventos.mjs` y O y P de `verificar-personal.mjs`, en Chromium. La CI los corre también en WebKit.

| Pantalla | Línea | Código | El cambio se ve | Lo que pide desde el cambio |
|---|---|---|---|---|
| Comensal | callada tras un latido | `master` | no se vio en 62 s | 0 lecturas, 0 líneas |
| Comensal | callada tras un latido | T-4.89 | 40.9 s | 1 lectura, 1 línea |
| Comensal | sana | `master` | 62 ms | 1 lectura, 0 líneas |
| Comensal | sana | T-4.89 | 62 ms | 1 lectura, 0 líneas |
| Personal | callada tras un latido | `master` | no se vio en 62 s | 0 de mesas y 0 de comandas, 0 líneas |
| Personal | callada tras un latido | T-4.89 | 38.5 s | 1 de mesas y 1 de comandas, 1 línea |
| Personal | sana | `master` | 59 ms | 1 de mesas y 1 de comandas, 0 líneas |
| Personal | sana | T-4.89 | 57 ms | 1 de mesas y 1 de comandas, 0 líneas |

El tiempo se cuenta desde el cambio, no desde el último latido; por eso puede ser menor de 40 s. En cada paso hay además una pantalla de control, la misma sin el plazo del silencio: si se entera, la línea no estaba callada y el paso sale en rojo.

## Un servidor que se calla de golpe

El teléfono no sabe si se calló su línea o el servidor entero, así que siempre espera al azar dentro de la ventana que el servidor mandó en el `hola` (ADR-018, punto 8). Cada teléfono es el `canal.ts` de verdad con su propio azar, contra el servidor simulado. «En fase»: todas las líneas dijeron lo último a la vez, que es lo peor.

| Líneas por worker | Ventana | En fase | Lecturas en el peor segundo | Aperturas en el peor segundo | La última lectura, desde que calla |
|---|---|---|---|---|---|
| 100 | 5 s | sí | 32 | 32 | 44.9 s |
| 100 | 5 s | no | 10 | 10 | 43 s |
| 250 | 5 s | sí | 67 | 67 | 44.9 s |
| 250 | 5 s | no | 15 | 15 | 43.9 s |
| 1,000 | 20 s | sí | 71 | 71 | 59.9 s |
| 1,000 | 20 s | no | 63 | 63 | 59.6 s |
| 2,000 | 40 s | sí | 73 | 73 | 79.9 s |
| 2,000 | 40 s | no | 66 | 66 | 78.7 s |

Cada teléfono hace una lectura y abre una línea, ni más ni menos. Sin la espera, y en fase, las 1,000 lecturas caerían en el mismo segundo. La ventana crece con las líneas para que reabrirlas no pase de 0.5 núcleos por worker, y de ahí sale el límite de esta regla: con muchas líneas, un cambio tarda en verse 40 s más la ventana.

Si las líneas nuevas también saludan y se callan, tras 3 seguidas el teléfono pasa a preguntar (AC-40.5) y prueba otra línea cada 60 s. Mientras la línea no diga algo más que `hola`, no deja de preguntar; por eso, al componerse la red pregunta hasta 25 s de más.

## Cuánto calla un servidor de verdad

300 líneas de comensales contra uvicorn con 2 workers (`latidos.mjs`). «Antes» es la API de `master`. La base se para reteniendo los bytes entre ella y la API, sin cerrar nada. Quien escucha aquí nunca cuelga, para poder medir el silencio entero.

| La base | Código | Silencio más largo | Mediana del más largo de cada línea | Líneas que callan más de 40 s | Latidos sin versión |
|---|---|---|---|---|---|
| sana | `master` | 25 s | 25 s | 0 de 300 | 0 |
| sana | T-4.89 | 25.1 s | 25 s | 0 de 300 | 0 |
| no contesta en 30 s | `master` | 50 s | 45.7 s | 172 de 300 | 0 |
| no contesta en 30 s | T-4.89 | 30 s | 30 s | 0 de 300 | 300 |
| no contesta en 120 s | `master` | 141.1 s | 137.5 s | 300 de 300 | 0 |
| no contesta en 120 s | T-4.89 | 30 s | 30 s | 0 de 300 | 1,189 |

Con la base sana no cambia nada: todos los latidos llevan versión y la base atendió 317 transacciones en 90 s, frente a 298 de `master` (cuentan también las de los trabajos de fondo). 300 teléfonos mirando en ese rato no pidieron nada.

### Qué hacen los teléfonos si la base no contesta

Los mismos 300, ahora cada uno con el `canal.ts` de esta rama: cierran, leen y vuelven a abrir. La base se para y después vuelve; 5 s antes de que vuelva cambia algo en cada mesa.

| La base no contesta | Servidor | Dan la línea por caída | Vuelven a abrir | Lecturas | En el peor segundo | Conexiones esperando a la base | Ven el cambio al volver la base (mediana · la última) |
|---|---|---|---|---|---|---|---|
| 30 s | `master` | 249 veces | 249 | 2,330 | 57 | 42 | 1 s · 6.1 s |
| 30 s | T-4.89 | 0 veces | 0 | 300 | 84 | 12 | 7.7 s · 9.9 s |
| 120 s | `master` | 300 veces | 590 | 5,487 | 111 | 42 | 16.5 s · 44.8 s |
| 120 s | T-4.89 | 0 veces | 0 | 1,796 | 133 | 42 | 8.2 s · 9.9 s |

- **El teléfono nuevo con el servidor de antes** es lo que habría salido sin este cambio: cada tropiezo de la base se volvía una ola de lecturas y de aperturas.
- **Conexiones.** Cada worker puede abrir 20 y además una para escuchar los avisos. El latido usa como mucho 4 a la vez, las mismas que antes; vencer su plazo no abre otra. Mientras una no conteste, el latido siguiente de esa línea espera la misma, y se suelta al cerrarse la línea. La primera versión la soltaba en cada latido para pedir otra (`variantes/soltando.patch`): con 120 s parada, PostgreSQL llegaba a tener 765 conexiones abiertas. En tres corridas, ahora llega a tener entre 229 y 251, y con `master`, entre 240 y 245 (las que la API suelta sin que la base conteste siguen contando de su lado).
- **Con la base mucho rato parada, el pool se llena igual:** los teléfonos leen por su cuenta cada 60 s si no saben nada (`GET /p/sesion`), y esas lecturas no tienen plazo en el servidor. Con 120 s parada llegan a 42 conexiones esperando, las mismas que antes. No es del latido y queda anotado.
- **Quien ya no vale** (lo retiraron, o la mesa se cerró) recibe su `fin` en cuanto lo dice la lectura, aunque acabe fuera de los 5 s: con lecturas lentas llega tarde, pero llega.
- **En el registro** sale un renglón cada 10 s por worker, con cuántos latidos salieron sin versión y por qué.
- **La línea se cierra a su hora** (AC-40.4) aunque la base no conteste: el latido espera 5 s o lo que le quede a la línea, lo que sea menos. Si la línea se acaba antes, ese latido no sale ni cuenta en el registro. La primera versión lo esperaba entero: de 4,329 cierres simulados, 388 llegaban tarde, hasta 4.9 s, y una línea podía durar 724.9 s, más de los 12 minutos. Ahora, ninguno; y entre el último mensaje y el cierre pasan 30 s como mucho, lejos de los 40 del teléfono (`vidas.py`).
- **Al volver la base**, el teléfono se pone al día solo. El latido sin versión no se lo dice: se lo dice el aviso que el servidor reparte al recuperar su escucha, a lo largo de 30 s como mucho (ADR-018, punto 8). **Tras una parada corta tarda más que antes** (mediana de 7.7 s, y antes 1 s): antes se enteraban pronto porque todos acababan de colgar y releían a la vez. Tras una larga tarda menos (8.2 s, y antes 16.5 s).

### Si las conexiones con la base mueren sin cerrarse

Es otro caso: el equipo de la base se cae y otro ocupa su lugar, o se corta la red sin que nadie lo diga. Las conexiones que la API tenía abiertas no contestan nunca, y las nuevas funcionan. Aquí mueren todas a la vez y 10 s después, con la escucha de los avisos ya recuperada, cambia algo en cada mesa.

**T-4.89 no lo arregla.** Las lecturas que iban por las conexiones muertas se quedan esperando, y con 4 así un worker no tiene turnos para avisar de nada: deja de mandar `cambio`. Los latidos siguen saliendo, sin versión, y el teléfono ve lo que cambió por su lectura de respaldo, que sale a los 60 s de no leer nada.

**En este caso el latido con plazo sale perdiendo.** Con el servidor de `master` la línea callaba, y el teléfono nuevo la daba por caída a los 40 s del último mensaje; ahora parece sana y espera al respaldo. En estas corridas, la mitad de los teléfonos ve el cambio en 33.7 s y el último en 50.4 s; con el servidor de `master`, en 16.3 s y 34 s. Cuánto se pierde depende de cuánto hacía del último mensaje y de la última lectura. A cambio, con la base parada los teléfonos ya no cuelgan y releen todos a la vez.

Se probó ponerle un plazo a la lectura. Los parches están en `variantes/`: `con-plazo.patch`, y `plazo-si-contesta.patch` con sus pruebas.

| Plazo de las lecturas | Mueren: el `cambio` llega por la línea (mediana · la última) | Base parada 120 s: conexiones abiertas en PostgreSQL |
|---|---|---|
| ninguno, `master` | no llegó en 120 s | entre 240 y 245 |
| **ninguno, T-4.89** | no llegó en 120 s | entre 229 y 251 |
| 5 s | 11.4 s · 12.5 s | 496 |
| 20 s | 40.4 s · 40.4 s | 410 |
| 40 s | 79.7 s · 82.2 s (225 de 300) | 344 |
| 20 s, y sólo si la base contesta a la escucha | 45.7 s · 45.7 s | 240 |

- **Ningún plazo a secas sirve:** con la base parada, los 3 abren más conexiones que `master`, porque cada lectura soltada pide otra; y el de 40 s, además, llega después que el respaldo.
- **El que sólo cuenta si la base contesta** (cada 5 s, el sondeo de la escucha) cumple las dos cosas, pero la persona no lo nota: la mitad de los teléfonos ve el cambio en 34.1 s, y sin él en 33.7 s. El pool sigue guardando conexiones muertas y las va dando una a una.
- **Por eso no entró.** La causa está en el pool (`app/db/database.py`) y alcanza a cualquier petición que reciba una de esas conexiones: sigue en su propia tarea.

### Un fallo que ya estaba y no es de esta tarea

La primera medida con la base sana daba silencios de hasta 26.9 s, también en `master` (26 s). No era el latido: era la consulta de los «No lo conozco» (`sesion.dudas_pendientes`), que va en cada lectura del estado de una mesa y del piso. Los estados que excluye van como parámetros. Si PostgreSQL sólo ha visto un estado en `miembro_sesion`, calcula que ese filtro no deja pasar a nadie y cruza a todos los comensales con todos.

| Base | La consulta sola | Silencio más largo, `master` | Silencio más largo, T-4.89 |
|---|---|---|---|
| con historial (4 estados) | 0.081 ms | 25 s | 25.1 s |
| recién estrenada (todos «activo») | 67.115 ms | 26 s | 26.9 s |

Con 300 comensales. El plan recorre todos los comensales de la base por cada comensal, así que crece con el cuadrado. En una base con historial no pasa: le puede tocar a una recién estrenada, a la noche simulada y a las pruebas de carga. En staging y en producción no se ha mirado. Vive en `app/services/sesion.py`, fuera del carril: es la tarea T-4.93. Las demás medidas de este informe van con la base con historial.

## Las lecturas del panel del dueño

Las tres lecturas de los pedidos en vivo (mesas, comandas y el detalle de una mesa) vencen a los 15 s, como las del comensal y las del personal. Antes, una que nadie contestaba dejaba al canal esperándola: ni otra lectura ni otra línea hasta ocultar la página y volver.

## Las pruebas

- **En rojo con el código de antes:** 74 pruebas (`salidas/pruebas-en-rojo.txt`).
- **74 mutaciones** (`mutaciones.mjs` y `mutaciones_latido.py`), todas en rojo:

| Dónde | Mutación | Pruebas en rojo |
|---|---|---|
| Teléfono | el `hola` no reinicia el plazo | 1 |
| Teléfono | el `cambio` no reinicia el plazo | 2 |
| Teléfono | el latido con versión no reinicia el plazo | 33 |
| Teléfono | el latido sin versión no reinicia el plazo | 8 |
| Teléfono | un mensaje que no se entiende no reinicia el plazo | 1 |
| Teléfono | el plazo no corre desde que se abre la línea | 1 |
| Teléfono | el plazo no empieza otra vez cuando el navegador la reconecta | 1 |
| Teléfono | el plazo cuenta con la página oculta | 7 |
| Teléfono | sin espera al azar | 4 |
| Teléfono | la espera al azar, siempre de 5 s | 20 |
| Teléfono | la espera al azar no usa la ventana del servidor | 6 |
| Teléfono | el silencio cuenta como línea sana | 11 |
| Teléfono | el `hola` la da por buena | 15 |
| Teléfono | nada la vuelve a dar por buena | 10 |
| Teléfono | la que viene de un silencio apaga el sondeo con el `hola` | 12 |
| Teléfono | darla por buena borra la cuenta aunque no viniera de un silencio | 1 |
| Teléfono | al volver sigue sin ser de fiar | 1 |
| Teléfono | la línea de quien durmió con la página a la vista se da por viva | 2 |
| Teléfono | la que reconectó el navegador sin `hola` cuenta como corte de línea sana | 1 |
| Teléfono | en modo degradado, la callada no deja su reintento | 1 |
| Teléfono | un reloj que retrocede retrasa la vuelta | 1 |
| Teléfono | al dejar de preguntar, nadie relee lo que falló | 5 |
| Teléfono | relee lo que falló aunque el mensaje ya haya pedido leer | 3 |
| Teléfono | un latido adelanta el reintento de una lectura que falló | 3 |
| Teléfono | un silencio se suma a los fallos de antes de una línea sana | 3 |
| Teléfono | la que sólo saludó y calló cuenta como sana | 1 |
| Teléfono | cuando el navegador la reconecta se olvida que ya había hablado | 1 |
| Teléfono | si había hablado se decide con el reloj del teléfono | 2 |
| Teléfono | el primer latido se salta lo que el servidor pidió esperar | 1 |
| Teléfono | la relectura no dice qué versión espera | 1 |
| Teléfono | con la cuenta pagada se pregunta sin fin | 4 |
| Teléfono | con la cuenta pagada, un fallo no se reintenta | 1 |
| Teléfono | la que dice algo que no se entiende y calla no pasa del primer fallo | 1 |
| Teléfono | la nueva que habla sigue sin ser de fiar | 1 |
| Teléfono | una línea sana que se corta no pone la cuenta en cero | 2 |
| Teléfono | al volver, la línea se cambia a los 20 s de silencio | 1 |
| Teléfono | al volver, la línea se conserva hasta los 80 s de silencio | 1 |
| Teléfono | el plazo cambia sin que cambie el latido | 12 |
| Teléfono | el latido cambia en el contrato sin que cambie el plazo | 1 |
| Teléfono | el servidor simulado late a otro ritmo | 8 |
| Teléfono | la lectura vencida del panel sigue viva en la red | 3 |
| Teléfono | las mesas y las comandas del panel, sin plazo | 4 |
| Teléfono | el detalle de la mesa del panel, sin plazo | 1 |
| Teléfono | el plazo del panel no atiende a quien corta la lectura | 2 |
| Servidor | sin plazo | 31 |
| Servidor | un plazo de 20 s | 14 |
| Servidor | al vencer cancela la lectura, y con ella la de quien esperaba la misma | 21 |
| Servidor | un latido a tiempo sale sin versión | 9 |
| Servidor | el latido siguiente suelta la lectura colgada y pide otra | 11 |
| Servidor | al irse la línea su lectura se queda | 25 |
| Servidor | una lectura que falla tarde sale como excepción sin recoger | 15 |
| Servidor | lo que la lectura diga tarde de quien ya no vale se tira | 10 |
| Servidor | una lectura que falla tarde por la base manda `fin` | 6 |
| Servidor | una línea cerrada se despierta con su última lectura | 1 |
| Servidor | la lectura de antes de un `cambio` da su versión | 1 |
| Servidor | cerrar dos veces cancela dos veces | 1 |
| Servidor | al irse el teléfono, la cancelación de su lectura revienta el flujo | 1 |
| Servidor | un renglón de registro por latido | 3 |
| Servidor | el último grupo del registro se pierde | 2 |
| Servidor | al apagarse el worker, el grupo pendiente se pierde | 1 |
| Servidor | si la base falla dentro del plazo, el latido repite la versión de antes | 1 |
| Servidor | la ventana de reconexión cambia y la simulación no se entera | 1 |
| Servidor | el renglón de todos lleva la petición de quien arrancó el turno | 1 |
| Servidor | el registro no dice por qué | 1 |
| Servidor | quien ya no vale recibe un latido en vez de `fin` | 13 |
| Servidor | un `fin` que llegó durante la espera deja salir antes el latido | 1 |
| Servidor | el latido espera sus 5 s aunque la línea se acabe antes | 17 |
| Servidor | en los últimos 15 s de la línea el latido ya no vence | 5 |
| Servidor | al acabarse la línea sale un latido sin versión | 9 |
| Servidor | al acabarse la línea se anota que la base no contesta | 9 |
| Servidor | al acabarse la línea se tira el latido que sí llegó a tiempo | 4 |
| Servidor | al acabarse la línea se pierde lo que llegó mientras tanto | 1 |
| Servidor | el servidor late cada 30 s | 31 |
| Servidor | el teléfono se cansa a los 35 s | 1 |

## Límites conocidos

- **Las líneas muertas siguen contando en los topes** hasta que el servidor nota que nadie las lee. Cada worker admite 300 por dirección de red, así que con más de 150 teléfonos en la misma, si todos dan su línea por caída a la vez, a parte de ellos la nueva le contesta 429 y se quedan preguntando hasta el siguiente intento.
- **Una persona con dos aparatos** tiene 3 líneas como mucho por worker, contando las muertas. Si uno de los dos tiene mala red, a su segunda o tercera línea nueva se cierra la del otro (`reemplazada`), que sigue preguntando y reabre la suya a los 60 s.
- **Dos cosas que ya estaban en `master` y van en T-4.95.** `usePiso.recargar` lee por su cuenta: si falla con la línea sana, el aviso de fallo se queda puesto. Y si las lecturas fallan y la versión anunciada no es la que se ve, cada latido vuelve a leer a los 25 s aunque el retroceso pida 60.

## Datos por conseguir

- Cada cuánto se queda callada una línea en un teléfono de verdad, y cuánto tardan en notarlo por su cuenta Safari y una línea que pasa por Cloudflare. Se obtiene en staging, dejando sin internet el router con el teléfono en el wifi.
- Los 40 s son un supuesto: los 25 s del latido más 15 de margen. Aquí nada los contradice con el servidor sano. En staging falta el silencio más largo de una línea sana a través de Cloudflare.

## Cómo se repite

```bash
npm --prefix frontend run build
VERBOSO=1 node frontend/scripts/verificar-eventos.mjs      # y verificar-personal.mjs
cd frontend && SALIDA=<archivo.jsonl> npx vitest run src/compartido/eventos/muchos-telefonos.test.ts
node docs/plan/perf/2026-12-25-linea-callada/latidos.mjs ahora 30 telefonos   # antes|ahora|soltando|plazo-N|plazo-si-contesta, 0|30|120|mueren, lineas|telefonos, [estrenada]
node docs/plan/perf/2026-12-25-linea-callada/mutaciones.mjs
uv run python docs/plan/perf/2026-12-25-linea-callada/mutaciones_latido.py
PYTHONPATH=. uv run python docs/plan/perf/2026-12-25-linea-callada/vidas.py   # o con el commit de antes: 584f37d
node docs/plan/perf/2026-12-25-linea-callada/informe.mjs
```
