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

# Gasta del plan de Claude
NODE_PATH="$(npm root -g)" node pruebas/visitantes/visitante.mjs mesero-distraido --con-modelo --salida /tmp/visita

# Las pruebas de la herramienta (sin modelo, sin credenciales, sin base)
NODE_PATH="$(npm root -g)" node --test pruebas/visitantes/probar.test.mjs
```

| Opción | Qué hace |
|---|---|
| `--salida CARPETA` | Dónde quedan `corrida.json` y las capturas. Vacía; si no se da, una temporal |
| `--tope N` | Acciones como mucho (60, supuesto) |
| `--ritmo R` | Encoge los tiempos de la gente con guion (para el robot) |
| `--modelo`, `--esfuerzo` | `claude-sonnet-5-6` y `medium` (supuesto) |

**No recibe ninguna dirección** (AC-46.9): levanta su propio servidor con una base nueva. No corre en la CI.

## Los cinco personajes (`personajes.mjs`)

`mesero-distraido`, `capitan-primer-dia`, `comensal-con-prisa`, `comensal-mayor` (letra grande) y
`duena-sin-tecnologia`. **Sólo el primero se ha corrido con modelo**; los otros cuatro esperan el sí de Calvin. El robot
comprueba que sus montajes arrancan.

## Qué recibe el visitante (AC-46.6)

El texto de su personaje, una primera frase y nueve acciones: mirar, tocar un punto, escribir, deslizar, volver,
esperar, enseñar la pantalla, anotar una duda y terminar. La gente de alrededor es un guion sin modelo que habla como la
gente («¿Sí les llegó nuestro pedido?»).

El CLI, sin que nadie lo pida, le añadía seis plugins integrados (uno lee `AGENTS.md`), un bloque sobre la máquina, la
fecha, el presupuesto y **el correo de la cuenta**. `modelo.mjs` apaga cada cosa, corre al visitante con una carpeta de
configuración vacía y **revisa cada petición** que salió; si lleva algo más, la corrida se corta. Con otra versión del
CLI, `probar.test.mjs` dice si algo nuevo se coló.

**Lo que no se manda entero no se puede revisar.** Hablando con la API de verdad, el CLI usa «Message Threads»: tras la
primera petición sólo manda lo nuevo. En la corrida del 28 de diciembre quedaron así 26 de 27 sin mirar. Ahora se apaga
(`CLAUDE_CODE_TETHER_LIVE=0`), la corrida se corta en la segunda si volviera y una corrida con peticiones sin revisar no
se da por buena. Una API de mentira en `127.0.0.1` no basta para verlo: el modo sólo se enciende cuando el CLI cree que
habla con Anthropic, así que la prueba la usa de intermediario HTTP.

## El informe

```bash
node pruebas/visitantes/informe.mjs <carpeta de la corrida> docs/research/<fecha>-visitante-<quién>.md
```

Antes, en la carpeta del informe (mismo nombre sin `.md`) va `juicio.json`: las sospechas con su gravedad, lo que se
supone, cómo repetirlas y los límites. Las cifras salen de `corrida.json`; con `-` en vez de la carpeta se regenera.

## Qué se guarda (AC-46.10)

Las capturas salen con cifras, QR, códigos y campos tapados (la lista de la noche, `TAPAR`). De los toques sobre el
teclado del PIN no se guardan las coordenadas. `corrida.json` se escribe ya tachado y pasa la revisión de la noche
(`loQueNoDebeSalir`). Los cuerpos de las peticiones, que llevan capturas sin tapar, se borran al acabar la corrida.

## Las piezas

| Archivo | Qué es |
|---|---|
| `visitante.mjs` | El arranque |
| `telefono.mjs` | Lo que se puede hacer con un teléfono, y lo que se anota |
| `mcp.mjs` | El teléfono como servidor MCP en 127.0.0.1 |
| `modelo.mjs` | El CLI aislado, la revisión de lo que recibe y el consumo |
| `mundo.mjs` | El servidor local, el aparato autorizado y la gente con guion |
| `robot.mjs` | El recorrido sin modelo |
| `api-de-mentira.mjs` | Para ver qué manda el CLI sin gastar nada |
| `informe.mjs` | El informe, desde la corrida y el juicio |

Si un texto o un botón de la app cambia, `robot.mjs` y `mundo.mjs` pueden fallar; el visitante con modelo no, porque no
los conoce.
