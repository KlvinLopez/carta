# Visitantes sin guion (T-4.68, Spec 008, US-46)

Un modelo usa Carta en un teléfono **sólo con lo que ve**, como la persona que es, y deja anotado dónde dudó. Sirve para
encontrar lo que ningún guion busca. Lo que dice son **sospechas**: se repiten a mano antes de anotarlas como fallo.

Marcha atrás: borrar esta carpeta (y `export` de `ClienteHttp` en `frontend/scripts/comun.mjs`).

## Cómo se corre

En esta máquina, con PostgreSQL local (`DATABASE_URL_SYNC`), la web construida y Chromium:

```bash
npm --prefix frontend ci && npm --prefix frontend run build

# Gratis: el robot prueba la herramienta entera, sin modelo
NODE_PATH="$(npm root -g)" node pruebas/visitantes/visitante.mjs mesero-distraido --robot --ritmo 0.3

# Gasta del plan de Claude. **Antes de cada visitante, el robot**: si algo de la app cambió, se ve gratis
NODE_PATH="$(npm root -g)" node pruebas/visitantes/visitante.mjs mesero-distraido --con-modelo --salida /tmp/visita

# Las pruebas de la herramienta (sin modelo, sin credenciales, sin base)
NODE_PATH="$(npm root -g)" node --test pruebas/visitantes/probar.test.mjs
```

| Opción | Qué hace |
|---|---|
| `--salida CARPETA` | Dónde quedan `corrida.json` y las capturas. Vacía y de una sola corrida (deja un candado); si no se da, una temporal |
| `--tope N` | Acciones como mucho (60, supuesto) |
| `--ritmo R` | Encoge los tiempos de la gente con guion (para el robot) |
| `--modelo`, `--esfuerzo` | `claude-sonnet-5-6` y `medium` (supuesto) |

**No recibe ninguna dirección** (AC-46.9): levanta su propio servidor con una base nueva. Sólo corre en Chromium (el
candado de red es de su navegador) y pide decir `--robot` o `--con-modelo`. No corre en la CI, que sólo comprueba que
sus piezas cargan.

**No sigue gastando solo.** El CLI corre bajo `vigia.mjs`: si el guion muere (también con `kill -9`) o se queda colgado
pasado el plazo, mata al grupo entero y borra la carpeta temporal. Con `SIGHUP`, `SIGTERM` o `SIGINT` el guion sale. Y el
CLI lleva su propio tope (`--max-turns`).

## Los cinco personajes (`personajes.mjs`)

`mesero-distraido`, `capitan-primer-dia`, `comensal-con-prisa`, `comensal-mayor` (letra grande) y
`duena-sin-tecnologia`. Los cinco se han corrido con modelo (el mesero, el 28 de diciembre; los otros cuatro, el 29),
una vez cada uno salvo la dueña, que fueron dos porque la primera se cortó. El robot comprueba que sus montajes
arrancan.

## Qué recibe el visitante (AC-46.6)

El texto de su personaje, una primera frase y nueve acciones: mirar, tocar un punto, escribir, deslizar, volver,
esperar, enseñar la pantalla, anotar una duda y terminar. La gente de alrededor es un guion sin modelo que habla como la
gente («¿Sí les llegó nuestro pedido?»).

El CLI, sin que nadie lo pida, le añadía seis plugins integrados (uno lee `AGENTS.md`), un bloque sobre la máquina, la
fecha, el presupuesto y **el correo de la cuenta**. `modelo.mjs` apaga cada cosa, corre al visitante con una carpeta de
configuración vacía y **revisa cada petición** que salió; si lleva algo más, si alguna no se puede leer o si hay menos
revisadas que respuestas, la corrida no se da por buena. Con otra versión del CLI, `probar.test.mjs` dice si algo nuevo
se coló.

La prueba siembra señuelos y antes comprueba que un CLI **sin** protecciones sí los manda: la memoria de la casa, el
`CLAUDE.md` y la ruta de la carpeta desde donde se lanza, el correo de la cuenta y la fecha. **No se han visto llegar**
(y por eso la prueba no dice nada de ellos) el `CLAUDE.md` de una carpeta adicional ni la variable
`CLAUDE_CODE_USER_EMAIL`, aunque la herramienta las quita igual.

**Lo que el CLI mete solo a media corrida.** Tras cinco respuestas seguidas sin texto añade un mensaje «system» («The
user hasn't heard from you in a while…») que el visitante lee. Con la API de mentira no se veía en corridas de dos
vueltas; lo encontró la primera corrida de la dueña. Se apagan los adjuntos (`CLAUDE_CODE_DISABLE_ATTACHMENTS=1`; las
capturas que contesta el teléfono siguen llegando) y las marcas remotas (`DISABLE_GROWTHBOOK=1`): con ellas lo que
recibe un visitante puede cambiar de un día a otro sin cambiar la versión (la sesión maestra vio aparecer así una
herramienta `advisor`; con una marca inventada no se ha reproducido, y la prueba usa otra marca que este CLI sí nota).
**El mesero del 28 de diciembre pudo recibir ese recordatorio:** 26 de sus 27 peticiones quedaron sin revisar, así que
no se sabe.

Cada petición se revisa **al escribirse**: algo de fuera, o algo que no se puede revisar, corta ahí mismo, para no pagar
entera una corrida que se va a tirar. El corte dice en qué petición, en qué mensaje y cuántas letras, no qué decía.

**Lo que no se manda entero no se puede revisar.** Hablando con la API de verdad, el CLI usa «Message Threads»: tras la
primera petición sólo manda lo nuevo. En la corrida del 28 de diciembre quedaron así 26 de 27 sin mirar. Ahora se apaga
(`CLAUDE_CODE_TETHER_LIVE=0`), la corrida se corta en la segunda si volviera y una corrida con peticiones sin revisar no
se da por buena. Una API de mentira en `127.0.0.1` no basta para verlo: el modo sólo se enciende cuando el CLI cree que
habla con Anthropic, así que la prueba la usa de intermediario HTTP.

**Lo que dura poco.** La captura sale con la pantalla quieta y las animaciones terminadas, así que un aviso de dos
segundos («Agregado a tu orden») no queda en ninguna. La acción lo dice aparte, «Un momento se leyó: «…»»: los mensajes
(`role="status"` y `role="alert"`) que **se vieron** desde la captura anterior y ya no están. No cuenta lo que es sólo
para el lector de pantalla, lo transparente, lo tapado, lo que sigue a la vista (ya va en la captura) ni lo que pasó
antes de que el visitante mirara por primera vez. Los números de un mismo mensaje no lo hacen otro («(5 s)» y «(4 s)»).
Un aviso de la app que no use esos papeles no se dice. Las corridas del 28 y 29 de diciembre son de antes de esto.

## Repetir a mano (AC-46.8)

```bash
NODE_PATH="$(npm root -g)" node pruebas/visitantes/repetir-mesero.mjs docs/research/<informe>/repeticion.json
NODE_PATH="$(npm root -g)" node pruebas/visitantes/repetir-cuatro.mjs docs/research/<fecha>-visitantes-repeticion.json
```

Sin modelo, en un teléfono con Lupita dentro: cuánto hay que bajar hasta «Atender» con 1, 2 y 4 comensales, y qué
texto cambia en la ventana al llegar cada aviso con el detalle de una mesa abierto. El informe enseña lo que mida.

`repetir-cuatro.mjs` (lo escribió la sesión maestra) repite lo de los otros cuatro: lo que enseña «Mi orden» en cada
fase, el aviso al agregar, la cuenta cerrada, lo que no crece con la letra grande, «Entraron N de M», las pestañas de la
capitana y el picante de la carta de prueba. Es una sola medición para cuatro informes: cada `juicio.json` la nombra en
`repeticion` y `informe.mjs` pone en cada uno sólo lo de su personaje.

## El informe

```bash
node pruebas/visitantes/informe.mjs <carpeta de la corrida> docs/research/<fecha>-visitante-<quién>.md
```

Antes, en la carpeta del informe (mismo nombre sin `.md`) va `juicio.json`: las sospechas con su gravedad, lo que se
supone, cómo repetirlas y los límites. Las cifras salen de `corrida.json`; con `-` en vez de la carpeta se regenera. Dos
campos opcionales del juicio: `repeticion` (otra ruta para lo medido; si falta el archivo, no se genera),
`otrosSinCorrer` (añade cuánto costarían los demás; sólo la primera corrida) y `enLaBase` (lo que quien revisó
comprobó después en la base de la corrida; el informe lo rotula como suyo).

**Sin dato no es cero.** Todos los mundos resumen lo mismo de la base (entraron, comandas, llamadas, pagos validados,
mesa libre y qué cambió en el menú). Un campo que la corrida no trae sale como «no se leyó», nunca como «ninguna» ni
«sin liberar». Las corridas de los comensales del 29 de diciembre no leyeron llamadas ni mesa, y la de la dueña
tampoco lo que ella cambió: su `corrida.json` se queda como salió.

## Qué se guarda (AC-46.10)

Las capturas salen con cifras, QR, códigos y campos tapados (la lista de la noche, `TAPAR`). De los toques sobre el
teclado del PIN no se guardan las coordenadas. `corrida.json` se escribe ya tachado y pasa la revisión de la noche
(`loQueNoDebeSalir`). Los cuerpos de las peticiones, que llevan capturas sin tapar, se borran al acabar la corrida.

**Una franja que sobra en algunas capturas.** La máscara se pinta sobre el sitio del campo aunque otra capa lo tape (con
la hoja de un platillo abierta, el buscador del menú deja una franja oscura sobre la foto). Se deja así: decidir desde
la página que un campo no se ve de verdad falla con un velo a medio transparentar, y el error saldría en una captura
guardada.

## Las piezas

| Archivo | Qué es |
|---|---|
| `visitante.mjs` | El arranque |
| `telefono.mjs` | Lo que se puede hacer con un teléfono, y lo que se anota |
| `mcp.mjs` | El teléfono como servidor MCP en 127.0.0.1 |
| `modelo.mjs` | El CLI aislado, la revisión de lo que recibe y el consumo |
| `vigia.mjs` | Mata al CLI si quien lo lanzó muere o se cuelga |
| `repetir-mesero.mjs` | La repetición a mano de lo que sospechó el mesero |
| `repetir-cuatro.mjs` | La de los otros cuatro |
| `cli-falso.mjs` | Para probar los cortes sin modelo |
| `mundo.mjs` | El servidor local, el aparato autorizado y la gente con guion |
| `robot.mjs` | El recorrido sin modelo |
| `api-de-mentira.mjs` | Para ver qué manda el CLI sin gastar nada |
| `informe.mjs` | El informe, desde la corrida y el juicio |

Si un texto o un botón de la app cambia, `robot.mjs` y `mundo.mjs` pueden fallar; el visitante con modelo no, porque no
los conoce.
