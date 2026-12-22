# Mapa de arquitectura de Carta

Un documento técnico para validar con detalle el sistema que estamos construyendo, componente por componente: arc42 en espíritu, diagramas al estilo C4, runbooks cortos y el plan de capacidad. Nació del reto «Advent of System Design» de Devmaxx (31 días) y cruza cada día con el componente de Carta que lo resuelve.

Tiene siete partes: la vista general (contexto y contenedores), los seis recorridos que importan, una ficha por componente, qué falla primero al crecer, el reto día por día, lo que los documentos dicen distinto del código y los datos por conseguir.

## Archivos

| Archivo | Qué es |
|---|---|
| `mapa.json` | La fuente única del contenido: fichas, recorridos, días del reto, diferencias, datos por conseguir, fuentes externas y las `verificaciones` contra el código. |
| `plantilla.html` | La página: estilo y fuentes de `docs/plan/decisiones/`, tokens de `/diseno-visual` con modo oscuro, y los ocho diagramas en SVG a mano entre `<!--DIBUJOS-->` y `<!--/DIBUJOS-->`. |
| `generar.py` | Valida el mapa y los diagramas, comprueba las `verificaciones` contra el árbol de trabajo y escribe `index.html` con las fuentes incrustadas. |
| `index.html` | Generado, no se versiona (`.gitignore` de esta carpeta). Se publica como artefacto. |

## Regenerar

```bash
python3 -I docs/plan/mapa-de-arquitectura/generar.py --formatear   # tras editar mapa.json con un guion
python3 -I docs/plan/mapa-de-arquitectura/generar.py
```

Los diagramas se miran en Chromium antes de entregar (390 y 1280 px, claro y oscuro). La página es muy alta y la captura de un elemento se agota: haz `scrollIntoView` del `<figure>` y captura la ventana con `clip`.

Sin argumento escribe `index.html`; con una ruta, escribe ahí. Sale con 1 y la lista de errores si algo no pasa. `--formatear` deja `mapa.json` en su forma canónica (lo que cabe en 120 columnas va en una línea), para que la siguiente edición deje una diferencia corta.

## Lo que comprueba `generar.py`

- **Cada ficha completa:** las diez partes (qué resuelve, cómo, stack, concepto, límites, señales, qué hacer, crecer, bajar, alternativas) y el estado separado en `hay`, `viene` y `doc`. Ninguna parte queda vacía: si no aplica, el texto empieza por «No aplica» y dice el motivo.
- **Cifras con fuente** (regla de Calvin del 13 de noviembre de 2026): un texto con una cifra lleva `fuente` o `supuesto`. No cuentan como cifra los identificadores del plan (`T-4.4`, `ADR-018`, `AC-42.1`), las referencias a secciones, las fechas, los códigos HTTP ni los nombres de producto con dígitos. En «cómo», la fuente es el archivo que se nombra. Los límites y lo que falla primero llevan origen siempre.
- **Supuestos con su medición:** todo `supuesto` apunta a un dato de `datos_por_conseguir` (`DC-xx`), que dice cómo medirlo y dónde queda.
- **Rutas que existen:** toda ruta del repositorio que nombra el texto existe, salvo las que una diferencia comprueba que faltan (`no_existe`) y `frontend/dist`, que se genera al construir.
- **El reto:** los 31 días, en orden, con el nombre exacto del reto, y cada día con sus fichas o con `no_aplica` y el motivo. Una ficha que dice tratar un día y el día que la cita casan en los dos sentidos.
- **Los diagramas:** cada `<figure>` con su `<figcaption>`; el `<svg>` con `role="img"`, un `aria-label` que diga qué muestra y `viewBox` (sin `width` ni `height`); colores con `currentColor` o las clases de la página; ni `<script>` ni `<style>` dentro; ids únicos entre diagramas; rótulos en cada uno. Todo diagrama de la plantilla se usa y todo diagrama que el mapa usa existe.
- **Las verificaciones:** cada afirmación tomada del código o de una medición se comprueba contra el árbol de trabajo. Cuatro formas: `contiene` (el archivo dice ese texto tal cual), `no_contiene` y `no_existe` (para las diferencias) y `filtro` + `ruta` + `valor` (un número de una línea de un JSONL de `docs/plan/perf/`). Cada ficha tiene al menos una.

## Reglas del contenido

- **Lo que hay, lo que viene y lo que sólo está escrito.** `hay` es lo que está en `master` en el `commit_base`; `viene` es lo decidido y todavía no en `master` (una tarea lanzada o una decisión tomada, con su id); `doc` es lo que sólo dice un documento. Lo que está en `master` puede no estar en producción: cuando importa, el texto dice qué versión lo tiene. Un elemento suelto puede llevar `estado` para marcarse igual.
- **Fuentes externas con enlace y fecha de consulta** en `fuentes_externas`; el texto las cita con `ext:<id>`. Si se tomaron de un informe del repositorio, `via` dice cuál.
- **Las diferencias no se corrigen aquí.** El mapa las lista con su archivo, su sección, lo que dice y lo que se encontró; la sesión maestra se las lleva a Calvin. Cuando un documento se corrige, su verificación `contiene` falla y la diferencia sale del mapa en el mismo cambio.
- **Nada sensible:** ni secretos, ni enlaces de mesa, ni tokens, ni datos personales, ni el estado de seguridad de una cuenta: el repositorio es público.
- **Diagramas a mano:** se editan en `plantilla.html`; las cifras de un diagrama son las mismas que las de las fichas, que son las que se verifican.

## Mantenimiento: quién lo actualiza y cuándo

El mapa describe sólo el estado vigente (regla de Calvin del 14 de noviembre de 2026): cómo se llegó va en 04 §11 y lo superado sale del mapa.

1. **Al integrar cada PR a `master`, la sesión maestra corre `generar.py`.** Si una verificación falla, el código cambió algo que el mapa afirma: se corrige la ficha en el PR que lo cambió o en el siguiente de la maestra, nunca se borra la verificación para que pase. (`generar.py` no corre en la CI: los flujos de `.github/` quedaron fuera de este encargo; añadirlo es una decisión de la maestra.)
2. **La tarea que cambie un componente actualiza su ficha** en el mismo PR: un archivo nuevo en «cómo», un límite que cambia, una señal o un código de error nuevo, una palanca que ya se aplicó.
3. **Cuando lo de `viene` entra a `master`**, pasa a `hay` o sale; si cambia un recorrido, se redibuja su diagrama en `plantilla.html` (el texto y el dibujo dicen lo mismo).
4. **Cuando algo se mide** (las corridas de staging de carga, la primera restauración real, las cuentas de Sentry, HetrixTools y Resend, el piloto), el dato sale de `datos_por_conseguir`, la cifra entra con su fuente y su verificación, y «Qué falla primero» se reordena si hace falta.
5. **Cuando Calvin decida una diferencia**, la maestra corrige el documento (o el código) y la diferencia sale del mapa en el mismo cambio, con su fila en 04 §11.
6. En cada actualización suben `actualizado`, `actualizado_texto` y `commit_base`. La sesión maestra republica `index.html` en el artefacto del mapa.

## Al actualizarlo: lo que enseñó la primera versión

La revisión independiente de la primera versión encontró 17 problemas; 16 eran reales. Para que no se repitan:

1. **Las cifras de capacidad están en dos sitios:** `docs/plan/perf/` (CPU, líneas, latencias) y `docs/research/` (disco, costo, simulador). La primera versión olvidó el segundo y con él el primer muro real: el disco de la base.
2. **Un runbook no contradice una decisión tomada:** antes de escribir «sube X» o «está pendiente», busca en `docs/plan/decisiones/registro.json`.
3. **Mira qué versión corre en producción** (`docs/plan/README.md`) antes de escribir un runbook: lo de `master` puede estar sólo en staging.
4. **Una verificación prueba que el fragmento existe, no que la frase sea cierta:** lee el código alrededor antes de explicar qué hace (la cuenta «30 + 30» del menú era falsa porque la respuesta descuenta la edad de la copia).
5. **Un runbook se prueba contra las salvaguardas del código:** «comprueba con `pytest`» sobre una base restaurada la habría vaciado.
6. **Repite la revisión independiente** en cada actualización grande: un subagente con sólo `mapa.json` y el código, sin tus conclusiones.
7. **Un paso de «qué hacer» se escribe sólo si el código o una guía muestran que se puede dar.** La segunda versión mandaba cambiar `DATABASE_URL` tras restaurar, a una base que Railway no puede ver. Si el camino no está escrito, el mapa dice que falta y lo lista como diferencia.
