# La conexión que el servidor cierra mientras el proxy la vuelve a usar (T-4.136)

Informe generado por `pruebas/carga/conexion-callada.mjs` el 2026-12-30; ninguna cifra es a mano. Se rehace con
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
| de fábrica (5 s) | 5 s | 3200 | 803 de 1600 | 10 | 3.13 | 6.25 | 3190 |
| el nuevo (130 s) | 3 s | 3200 | 1600 de 1600 | 0 | 0.00 | 0.00 | 3200 |
| el nuevo (130 s) | 5 s | 3200 | 1600 de 1600 | 0 | 0.00 | 0.00 | 3200 |

Los 502 son segundas peticiones que salieron por una conexión que uvicorn estaba cerrando; la última columna muestra
que la API **no los recibió** (llegaron = `POST` − 502). uvicorn no manda la cabecera `Keep-Alive`
(vistas: 0), así que el proxy no se entera del plazo y no quita la conexión a tiempo.

## Cada cuánto pasaría de verdad

Sólo falla la petición que sale en el instante del cierre. De la fila «de fábrica, 5 s»: 10 fallos de 1600
segundas repartidas en 40 ms dan un instante de **0.25 ms** en esta máquina (reutilizaron la conexión
803: el corte cae dentro de esos 40 ms, así que lo cubren entero). Con peticiones al azar (Poisson,
λ por segundo y por conexión) **[supuesto]**, la probabilidad de que un `POST` caiga en él es λ·e^(−λ·5)·instante; el peor
caso es λ = 1/5 (una petición cada 5 s por esa conexión):

| Instante | Dura | Peor caso: un `POST` de cada |
|---|---|---|
| la medida aquí (misma máquina) | 0.25 ms | 54,366 |
| la medida más 1 ms de red entre el proxy y la API [supuesto] | 1.25 ms | 10,873 |
| la medida más 10 ms de red entre el proxy y la API [supuesto] | 10.25 ms | 1,326 |

Fuera del peor caso es más raro. La red importa: el proxy no sabe que la API cerró hasta que le llega el aviso, así
que el instante crece con lo que tarda la red entre los dos.

**Datos por conseguir:** (1) si el borde de Railway reutiliza sus conexiones con la aplicación y cuánto las guarda
(preguntar a su soporte; su documentación da 60 s para las suyas, no dice para éstas); (2) cuántos 502 hay sobre los
`POST` de staging y producción en un periodo con tráfico (registros HTTP del despliegue en el panel de Railway); (3) el
tiempo de ida y vuelta entre el borde y la aplicación.

## El apagado

De `SIGTERM` a que termina el proceso, con 50 conexiones calladas abiertas y una línea de avisos del personal
(`/op/eventos`), 3 veces cada una. Railway da 5 s.

| uvicorn | Milisegundos | Mediana | Calladas abiertas → cerradas | La línea se cerró |
|---|---|---|---|---|
| de fábrica (5 s) | 3334 · 3479 · 3468 | 3468 | 50→50 · 50→50 · 50→50 | sí |
| el nuevo (130 s) | 3374 · 3239 · 3621 | 3374 | 50→50 · 50→50 · 50→50 | sí |

## Qué ve quien pide cuando el borde contesta 502 (leído en el código, sin medir)

Es un HTML sin la envoltura de la API: `aErrorApi` (`comensal/entrada/servicio.ts`) lo vuelve un error genérico de
estado 502. En el fallo medido arriba la API **no recibió** la petición. Un 502 por otra causa (la aplicación muere
después de guardar) puede llegar con lo pedido ya hecho, y el teléfono no distingue los dos casos.

| Acción | Si no llegó | Si sí se hizo | Lo que dice hoy |
|---|---|---|---|
| Confirmar mi orden | La orden sigue armándose; al tocar otra vez va la misma `Idempotency-Key` | La misma clave devuelve la respuesta guardada; la lectura que trae la orden confirmada quita el aviso | «No pudimos completar la acción. Inténtalo de nuevo.» |
| Agregar un platillo | No se agregó; tocar otra vez es correcto | Sin clave: tocar antes de que la lectura lo enseñe lo agrega dos veces (la clave al agregar es T-4.140; en el panel, T-4.141) | El mismo |
| Llamar al mesero | No sonó | La clave se conserva 3 minutos: el segundo toque no llama dos veces | «No pudimos avisar al mesero. Inténtalo de nuevo.» |
| «Atender» (personal) | Sigue sin atender | Repetir no da error | «No sabemos si se aplicó. Revisa la mesa antes de repetirlo.» |

Ninguna se repite sola. «Atender» dice la verdad; las tres del comensal dicen «no pudimos» de algo que quizá sí quedó.
Eso no se cambia en esta tarea.

## Antecedentes en el repositorio

Guiones de Node que hablan directo con uvicorn ya caían por esto mismo: 15 de 250 peticiones antes y 0 después de
dejar de reutilizar conexiones (skill `/pruebas`), y 56 de 250 antes en `frontend/scripts/comun.mjs`. Son
mediciones de guiones, sin proxy en medio: no sustituyen la de arriba.
