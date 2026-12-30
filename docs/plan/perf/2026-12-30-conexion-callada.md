# La conexión que el servidor cierra mientras el proxy la vuelve a usar (T-4.136)

Informe generado por `pruebas/carga/conexion-callada.mjs` el 2026-12-30. Las cifras de sus tablas las saca el guion;
lo que viene de otra parte dice de dónde. Se rehace con
`node pruebas/carga/conexion-callada.mjs --informe <este archivo>`.

**Qué se midió.** La orden del `CMD` del `Dockerfile` (uvicorn 0.58.0, dos workers) sobre una base con la semilla, en una sesión de nube (Node v22.24.0), todo en la misma máquina.
Delante, un proxy que guarda una conexión por cliente, la reutiliza y contesta 502 sin repetir. 1600 clientes,
uno cada 7 ms: cada uno manda `POST /p/mesa/ver`, espera *espera* ± 20 ms y manda otro. Esa ruta pasa por la
base y no escribe nada, así que se puede repetir sin gastar la mesa. «De fábrica» es la misma orden sin
`--timeout-keep-alive` (uvicorn: 5 s); «el nuevo», con `--timeout-keep-alive 130`.

Los clientes y el proxy son de Node, que no repite un `POST`. No se midió con un navegador hablando directo con
uvicorn a propósito: Chromium vuelve a mandar solo el `POST` cuya conexión reutilizada se cierra sin contestar
(comprobado aparte con el Chromium 159 de Playwright contra un servidor de juguete; este guion no lo repite), y
eso taparía el corte. Con un proxy en medio el navegador recibe un 502, que es una respuesta, y no reenvía.

## Los cuatro números

| uvicorn | Espera | `POST` | Segundas por la misma conexión | 502 | por cada mil `POST` | por cada mil segundas | `POST` que llegaron a la API |
|---|---|---|---|---|---|---|---|
| de fábrica (5 s) | 3 s | 3200 | 1600 de 1600 | 0 | 0.00 | 0.00 | 3200 |
| de fábrica (5 s) | 5 s | 3200 | 813 de 1600 | 8 | 2.50 | 5.00 | 3192 |
| el nuevo (130 s) | 3 s | 3200 | 1600 de 1600 | 0 | 0.00 | 0.00 | 3200 |
| el nuevo (130 s) | 5 s | 3200 | 1600 de 1600 | 0 | 0.00 | 0.00 | 3200 |

Los 502 son segundas peticiones que salieron por una conexión que uvicorn estaba cerrando; la última columna muestra
que la API **no los recibió** (llegaron = `POST` − 502). uvicorn no manda la cabecera `Keep-Alive`
(vistas: 0), así que el proxy no se entera del plazo y no quita la conexión a tiempo.

## Cada cuánto pasaría de verdad

Sólo falla la petición que sale en el instante del cierre. En esta corrida, la fila «de fábrica, 5 s» dio 8 fallos de
1600 segundas (reutilizaron la conexión 813: el cierre cae dentro de los 40 ms en que se reparten). La
revisión de la maestra B la repitió 20 veces y salieron entre 3 y 20 de 1,600 (media 9.7). Con eso, el instante
dura **entre 0.07 y 0.50 ms** en esta máquina. Con peticiones al azar (Poisson, λ por segundo y por conexión)
**[supuesto]**, la probabilidad de que un `POST` caiga en él es λ·e^(−λ·5)·instante; el peor caso es λ = 1/5 (una
petición cada 5 s por esa conexión):

| Instante | Dura | Peor caso con llegadas al azar: un `POST` de cada |
|---|---|---|
| la medida aquí (misma máquina) | 0.07 a 0.50 ms | de unos 27,000 a unos 180,000 |
| la medida más 1 ms de ida y vuelta entre el proxy y la API [supuesto] | 1.07 a 1.50 ms | de unos 9,100 a unos 13,000 |
| la medida más 10 ms de ida y vuelta entre el proxy y la API [supuesto] | 10.07 a 10.50 ms | unos 1,300 |

Con llegadas al azar, fuera de ese λ es más raro. **No lo es para quien pide a intervalos fijos cerca de
5 s**, que cae siempre cerca del cierre: la fila «de fábrica, 5 s», con peticiones a 5 s ± 20 ms, da 8
de 1600. En Carta hay cadencias así: el lote de la analítica del comensal (`INTERVALO_ENVIO_MS`, 5000 ms: un
`POST` que sale ese tiempo después del primer evento nuevo) y el modo degradado del personal
(`INTERVALO_DEGRADADO_PERSONAL_MS`, 5000 ms: lecturas). Les toca si por esa conexión no pasa nada más en medio.

La red importa: el proxy no sabe que la API cerró hasta que le llega el aviso, así que el instante crece con el tiempo
de ida y vuelta entre los dos.

**Datos por conseguir:** (1) si el borde de Railway reutiliza sus conexiones con la aplicación y cuánto las guarda
(preguntar a su soporte; los 60 s que publica son de la conexión del cliente con el borde; si con la aplicación
guardara más de 130 s, el corte seguiría existiendo, más raro, y nada empeora); (2) cuántos 502 hay sobre los
`POST` de staging y producción en un periodo con tráfico (registros HTTP del despliegue en el panel de Railway); (3) el
tiempo de ida y vuelta entre el borde y la aplicación.

## El apagado

De `SIGTERM` a que termina el proceso, con 50 conexiones calladas abiertas y una línea de avisos del personal
(`/op/eventos`), 3 veces cada una. Railway da 5 s.

| uvicorn | Milisegundos | Mediana | Calladas abiertas → cerradas | La línea se cerró |
|---|---|---|---|---|
| de fábrica (5 s) | 3580 · 3571 · 3610 | 3580 | 50→50 · 50→50 · 50→50 | sí |
| el nuevo (130 s) | 3568 · 3729 · 3591 | 3591 | 50→50 · 50→50 · 50→50 | sí |

## Lo que cuesta guardarlas (medido por la revisión, fuera de este guion)

La revisión de la maestra B, el 30 de diciembre: 2,000 conexiones calladas suman unos 8.5 MB por worker, igual con 5
que con 130 s, y ninguna conexión de la base; con 2,000 calladas y una línea, el apagado tarda 3.7 s con 5 y 3.4 s con
130.

## Qué ve quien pide cuando el borde contesta 502 (leído en el código, sin medir)

Es un HTML sin la envoltura de la API: `aErrorApi` (`comensal/entrada/servicio.ts`) lo vuelve un error genérico de
estado 502. En el fallo medido arriba la API **no recibió** la petición. Un 502 por otra causa (la aplicación muere
después de guardar) puede llegar con lo pedido ya hecho, y el teléfono no distingue los dos casos.

| Acción | Si no llegó | Si sí se hizo | Lo que dice hoy |
|---|---|---|---|
| Confirmar mi orden | La orden sigue armándose; al tocar otra vez va la misma `Idempotency-Key` | La misma clave devuelve la respuesta guardada; la lectura que trae la orden confirmada quita el aviso | «No pudimos completar la acción. Inténtalo de nuevo.» |
| Agregar un platillo | No se agregó; tocar otra vez es correcto | Sin clave: tocar antes de que la lectura lo enseñe lo agrega dos veces (la clave al agregar es T-4.140; en el panel, T-4.141) | El mismo |
| Llamar al mesero, desde «Mi orden» | No sonó | La clave se conserva 3 minutos: el segundo toque no llama dos veces | «No pudimos completar la acción. Inténtalo de nuevo.» |
| Llamar al mesero, desde las hojas de la cuenta | No sonó | Lo mismo | «No pudimos avisar al mesero. Inténtalo de nuevo.» |
| Llamar, desde la pantalla de otra mesa | No sonó | Lo mismo | «No pudimos avisar. Revisa tu señal e inténtalo de nuevo.» |
| «Atender», en el detalle de la mesa (personal) | Sigue sin atender | Repetir no da error | «No sabemos si se aplicó. Revisa la mesa antes de repetirlo.» |
| Atender una llamada o «Todo bien», en la lista de mesas (personal) | Sigue como estaba | La lista se vuelve a leer y enseña lo que quedó | «No pudimos hacerlo. Inténtalo de nuevo en un momento.» |

Ninguna se repite sola. Salvo el detalle de la mesa, que dice que no se sabe, todas dicen «no pudimos» de algo que
quizá sí quedó. Eso no se cambia en esta tarea.

## Antecedentes en el repositorio

Guiones de Node que hablan directo con uvicorn ya caían por esto mismo: 15 de 250 peticiones antes y 0 después de
dejar de reutilizar conexiones (skill `/pruebas`), y 56 de 250 antes en `frontend/scripts/comun.mjs`. Son
mediciones de guiones, sin proxy en medio: no sustituyen la de arriba.
