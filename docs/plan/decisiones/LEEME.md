# Registro de decisiones de Carta

**Regla de Calvin del 17 de diciembre de 2026:** lo que falta decidir y lo decidido viven sólo en `registro.json`. Ningún otro documento lleva su propia lista de «pendientes de Calvin»: apunta aquí por id (`A3`, `B9`…). 04 §11 sigue contando cómo se llegó a cada decisión (bitácora); el registro dice sólo el estado vigente.

## Archivos

| Archivo | Qué es |
|---|---|
| `registro.json` | La fuente única: tarjetas, guías paso a paso («Tus pasos») y las afirmaciones sobre el código que se comprueban al generar. |
| `plantilla.html` | La página que dibuja el registro (escenarios con actores, diagramas, maquetas de teléfono, opciones y la copia de respuestas). |
| `generar.py` | Valida el registro, comprueba `verificaciones` contra el código y escribe `index.html` con las fuentes incrustadas. |
| `index.html` | Generado, no se versiona (`.gitignore`). Se publica como artefacto. |

## Ciclo de una tarjeta

1. **`decidir`**: trae contexto suficiente para contestar sin preguntar: escenario con actores (`escena`), al menos un dibujo (`visual`), lo que importa (`problema`) y qué pasa con cada opción (`opciones[].efectos`). Una sola opción `rec`, salvo `multiple`.
2. Calvin contesta en la página y pega el texto en el chat de la sesión maestra.
3. **`por_hacer`**: la maestra pasa la tarjeta, escribe `decision`, `quien` y `tu_parte`, y añade la fila del día en 04 §11.
4. **`hecho`**: cuando su PR entra a `master`, con `pr` (enlace) y `fecha`.
5. **`se_queda`**: decisiones que no piden construir nada, con `decision`, `fecha` y `fuente`.

Una tarjeta que absorbe a otra lleva su id en `tambien`; el id absorbido ya no existe como tarjeta.

## Los pasos de Calvin

Pedido de Calvin del 24 de diciembre de 2026: en orden, de lo corto a lo largo, y sin mandarlo a otro lado. `generar.py` falla si no se cumple.

- **El orden de `pasos` es el orden en que se hacen**, por esfuerzo y dependencias, en las `tandas` del registro. Lo que un paso necesita (`antes`) o menciona (`{P11}`) está más arriba; sólo `sirve` puede hablar de lo que viene después. La clave (P11) no es el orden: no se renumera, porque otros documentos la citan.
- **Un paso se basta solo.** Trae cada clic, cada valor y cada comando; no cita tareas, secciones ni documentos. Si algo lo puede comprobar la maestra, no se le pide a él. La única excepción de hoy es el ensayo de P9: seguir la guía es justo lo que se prueba, y va con su enlace directo.
- Cada paso lleva `tiempo` (estimado, [supuesto]), `con` (qué necesita), `por_que` y `sirve`. Un renglón es un texto, un rótulo `{"parte"}` o `{"t", "copia"}` con lo que se copia tal cual; `estado` abre el paso y dice «En curso».
- Un comando que espera algo escrito (`Read-Host`) va en un solo bloque de una línea: en PowerShell, la línea siguiente se pega como respuesta.
- Un paso terminado se quita de la lista y queda en 04 §11.

## Reglas del contenido

- **Cifras con fuente.** Toda cifra dice de dónde sale (`fuente` de la tarjeta, y `fuente` obligatoria en las barras). Lo que es juicio se escribe como supuesto.
- **Lo que se afirma del código o de una medición se comprueba.** Si una tarjeta cita un valor del código (un tope, un texto, un plazo), entra en `verificaciones` con el archivo y el fragmento exacto (`contiene`). Si cita una cifra de una medición guardada en JSON, entra con el archivo, la `ruta` de claves separadas por puntos, el `valor` y sus `decimales`. `generar.py` falla si el código o la medición cambiaron.
- **Nada del estado de seguridad de una cuenta** (segundo factor, llaves, proxies, quién tiene acceso): el repositorio es público. Esos pasos se dan en el chat (lección 87 de `/orquestar`).
- **Sin enlaces de mesa, tokens ni datos personales.**

## Regenerar y publicar

```bash
python3 -I docs/plan/decisiones/generar.py --formatear   # tras editar registro.json con un guion
python3 -I docs/plan/decisiones/generar.py
```

`--formatear` deja `registro.json` en su forma canónica (lo que cabe en 120 columnas va en una línea), para que la siguiente edición deje una diferencia corta. Sin argumento, sale con 1 y la lista de errores si el registro no pasa. La sesión maestra republica `index.html` en el artefacto «Decisiones de Carta» con `publish_files` y su `base_version`, y en cada vuelta de preguntas sube `actualizado` (la fecha) y `edicion` (única por vuelta: `AAAA-MM-DD-N` si hay más de una el mismo día). Las respuestas que Calvin marque se guardan en su navegador con la clave `carta-decisiones-<edicion>`: una tarjeta que vuelve con opciones nuevas no hereda la respuesta vieja.
