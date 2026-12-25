# La línea que se queda callada (T-4.89, AC-40.13)

> Generado por [`2026-12-25-linea-callada/informe.mjs`](2026-12-25-linea-callada/informe.mjs) con lo que hay en `salidas/`. Todo se midió en local, en un contenedor de 4 núcleos: sin Cloudflare, sin Railway y sin un teléfono de verdad. El encargo, con lo que midió la maestra B antes de empezar, está en [04 §8, T-4.89](../04_Fases_y_Tareas.md).

## En corto

- Una línea que deja de traer datos sin cerrarse ya no deja la pantalla vieja: a los 40 s sin ningún mensaje, el teléfono la cierra, lee y abre otra.
- Hasta 250 líneas por worker, el peor caso para ver un cambio es de unos 45 s. **Con más líneas crece, porque la espera al azar crece:** 60 s con 1,000 y 80 s con 2,000.
- Con el servidor sano, el silencio más largo que vio una línea fue de 26.9 s: quedan 13.1 s de margen.
- **Lo que queda sin arreglar:** si la base deja de contestar más de unos 15 s, el latido también se retrasa y todos los teléfonos dan por caídas líneas que viven. Se arregla en el servidor (ver «Si la base no contesta»).

## En el navegador

Un intermediario deja pasar el primer latido y después calla la línea sin cerrarla. Entonces cambia algo: se sienta otra persona o entra una comanda. Son los pasos 19 y 20 de `verificar-eventos.mjs` y O y P de `verificar-personal.mjs`, en Chromium. La CI los corre también en WebKit.

| Pantalla | Línea | Código | El cambio se ve | Lo que pide desde el cambio |
|---|---|---|---|---|
| Comensal | callada tras un latido | `master` | no se vio en 62 s | 0 lecturas, 0 líneas |
| Comensal | callada tras un latido | T-4.89 | 41.3 s | 1 lectura, 1 línea |
| Comensal | sana | `master` | 62 ms | 1 lectura, 0 líneas |
| Comensal | sana | T-4.89 | 59 ms | 1 lectura, 0 líneas |
| Personal | callada tras un latido | `master` | no se vio en 62 s | 0 de mesas y 0 de comandas, 0 líneas |
| Personal | callada tras un latido | T-4.89 | 34.3 s | 1 de mesas y 1 de comandas, 1 línea |
| Personal | sana | `master` | 59 ms | 1 de mesas y 1 de comandas, 0 líneas |
| Personal | sana | T-4.89 | 60 ms | 1 de mesas y 1 de comandas, 0 líneas |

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

Cada teléfono hace una lectura y abre una línea, ni más ni menos. Sin la espera, y en fase, las 1,000 lecturas caerían en el mismo segundo. La ventana crece con las líneas para que reabrirlas no pase de medio núcleo por worker, y de ahí sale el límite de esta regla: con muchas líneas, un cambio tarda en verse 40 s más la ventana.

Si las líneas nuevas también saludan y se callan, a la tercera el teléfono pasa a preguntar (AC-40.5) y prueba otra línea una vez por minuto. Mientras la línea no diga algo más que `hola`, no deja de preguntar; por eso, al componerse la red pregunta hasta 25 s de más.

## Cuánto calla un servidor de verdad

300 líneas de comensales contra uvicorn con 2 workers, sin que nadie escriba nada, durante 75 s (`latidos.mjs`).

| Caso | Mensajes | Silencio más largo | Mediana del más largo de cada línea | Líneas que callan más de 40 s |
|---|---|---|---|---|
| Servidor sano | 707 | 26.9 s | 26 s | 0 de 300 |
| La base no contesta durante 30 s | 547 | 51.1 s | 49.3 s | 300 de 300 |

### Si la base no contesta

El latido revisa que quien escucha siga valiendo, y para eso lee el estado antes de salir. Esa lectura no tiene plazo propio: mientras la base no conteste, el latido espera. Pasado el margen, los teléfonos cierran una línea que vive y vuelven a leer y a abrir, repartidos al azar, cuando a la base le cuesta contestar. No se pierde ningún cambio, porque tampoco lo habrían visto antes, pero es carga que no ayuda. **Propuesta, fuera de esta tarea** (`app/services/avisos.py`): si la lectura tarda más de unos 5 s [supuesto], que el latido salga sin versión, como ya sale cuando la lectura falla.

## Las lecturas del panel del dueño

Las tres lecturas de los pedidos en vivo (mesas, comandas y el detalle de una mesa) vencen a los 15 s, como las del comensal y las del personal. Antes, una que nadie contestaba dejaba al canal esperándola: ni otra lectura ni otra línea hasta ocultar la página y volver.

## Las pruebas

- **En rojo con el código de antes:** 24 pruebas (`salidas/pruebas-en-rojo.txt`).
- **26 mutaciones** (`mutaciones.mjs`), todas en rojo:

| Mutación | Pruebas en rojo |
|---|---|
| el `hola` no reinicia el plazo | 1 |
| el `cambio` no reinicia el plazo | 2 |
| el latido con versión no reinicia el plazo | 22 |
| el latido sin versión no reinicia el plazo | 9 |
| un mensaje que no se entiende no reinicia el plazo | 1 |
| el plazo no corre desde que se abre la línea | 1 |
| el plazo no empieza otra vez cuando el navegador la reconecta | 1 |
| el plazo cuenta con la página oculta | 4 |
| sin espera al azar | 5 |
| la espera al azar, siempre de 5 s | 9 |
| la espera al azar no usa la ventana del servidor | 6 |
| el silencio cuenta como línea sana | 4 |
| el `hola` la da por buena | 3 |
| nada la vuelve a dar por buena | 2 |
| la que viene de un silencio apaga el sondeo con el `hola` | 2 |
| darla por buena borra la cuenta aunque no viniera de un silencio | 1 |
| al volver sigue sin ser de fiar | 1 |
| la línea de quien durmió con la página a la vista se da por viva | 1 |
| la que reconectó el navegador sin `hola` cuenta como corte de línea sana | 1 |
| en modo degradado, la callada no deja su reintento | 1 |
| un reloj que retrocede retrasa la vuelta | 1 |
| el plazo cambia sin que cambie el latido | 12 |
| el latido cambia en el contrato sin que cambie el plazo | 1 |
| las mesas y las comandas del panel, sin plazo | 3 |
| el detalle de la mesa del panel, sin plazo | 1 |
| el plazo del panel no atiende a quien corta la lectura | 2 |

## Datos por conseguir

- Cada cuánto se queda callada una línea en un teléfono de verdad, y cuánto tardan en notarlo por su cuenta Safari y una línea que pasa por Cloudflare. Se obtiene en staging, dejando sin internet el router con el teléfono en el wifi.
- Los 40 s son un supuesto: los 25 s del latido más 15 de margen. Aquí nada los contradice con el servidor sano. En staging falta el silencio más largo de una línea sana a través de Cloudflare.

## Cómo se repite

```bash
npm --prefix frontend run build
VERBOSO=1 node frontend/scripts/verificar-eventos.mjs      # y verificar-personal.mjs
cd frontend && SALIDA=<archivo.jsonl> npx vitest run src/compartido/eventos/muchos-telefonos.test.ts
node docs/plan/perf/2026-12-25-linea-callada/latidos.mjs sana   # y parada
node docs/plan/perf/2026-12-25-linea-callada/mutaciones.mjs
node docs/plan/perf/2026-12-25-linea-callada/informe.mjs
```
