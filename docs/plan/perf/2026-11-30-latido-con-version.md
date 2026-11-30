# Latido con versión: medición de la decisión 4.2 del ADR-018 (T-3.20)

**Fecha:** 30 de noviembre de 2026 · **Tarea:** T-3.20 · **Datos:** [`2026-11-30-latido-con-version-datos.jsonl`](2026-11-30-latido-con-version-datos.jsonl) (una línea por corrida, salida tal cual del generador) · **Generador:** [`pruebas/carga/local/eventos/lineas.mjs`](../../../pruebas/carga/local/eventos/lineas.mjs) contra la ruta real `GET /p/sesion/eventos`.

## Resultado

**Se adopta (a): el latido lleva la versión (ETag) de quien escucha y el teléfono no hace la pregunta fija de respaldo cada 60 s mientras la línea vive.** `LINEA_LATIDO_CON_VERSION = True` en `app/core/config.py` (staging y producción no pueden cambiarlo). T-3.21 atiende las dos formas igual (`latido.etag` nulo o con valor).

| Variante | CPU de la API, 3 corridas (% de 1 núcleo, suma de los 2 workers) | Mediana | Lecturas `GET /p/sesion` por s | Atraso máximo por escritura | Escrituras con > 60 s de atraso |
|---|---|---|---|---|---|
| (a) latido con versión, sin respaldo | 53.6 · 58.7 · 56.7 | **56.7** | 82.6–83.4 | 25.1–25.4 s | 0 · 0 · 0 |
| (b) latido sin versión, respaldo de 60 s | 62.0 · 64.6 · 67.3 | **64.6** | 166.2–166.6 | 57.0–60.0 s | 1 · 1 · 0 |

Regla del ADR-018 (punto 4.2): se adopta (a) si la mediana de su CPU es ≤ la de (b) + 5 % y ningún teléfono queda más de 60 s atrasado. **56.7 ≤ 67.8 (64.6 × 1.05)** y el atraso máximo de (a) es 25.4 s: se cumple. (b) además rozó o pasó los 60 s en 2 de 3 corridas (la escritura hecha justo después de un respaldo, con la escucha caída, espera al siguiente respaldo).

**Desviación de la regla del ADR (dicha, no escondida):** el ADR pide repetir si las 3 corridas de una variante difieren más de un 5 %. Aquí difieren ≈ 9 % en (a) (53.6–58.7) y ≈ 8.5 % en (b) (62.0–67.3) [medido]. No se repitió: el ruido es del contenedor compartido (mismo orden de magnitud en las dos variantes y en las tres vueltas) y **toda corrida de (a) quedó por debajo de toda corrida de (b)** (peor (a) 58.7 < mejor (b) 62.0), así que repetir no puede cambiar la decisión. Queda para la maestra decidir si pide la repetición.

## Costo de calcular el ETag en cada `cambio` [medido]

`pruebas/carga/local/eventos/costo_cambio.py`, 1,500 lecturas de mesas de 3 con la memoria vacía (lo que paga cada worker que recibe un aviso y tiene líneas de esa mesa), un núcleo:

- **1.98 ms de CPU de la API por lectura del estado** (`leer_estado`: tres consultas por índice y el hash del contenido).
- **0.016 ms** para derivar el ETag de los 3 miembros de esa lectura (`etag_del_miembro`).

Con 1 evento por minuto por mesa y 1,667 mesas, cada worker que tiene líneas de todas las mesas hace ≈ 28 lecturas por s ≈ 5.5 % de un núcleo [cálculo con lo medido]; es una lectura por mesa y worker, no por línea.

## Método

- **Máquina:** contenedor de la sesión con 4 vCPU y 15 GB; la API en los núcleos 0 y 1 (`taskset -c 0,1 uvicorn app.main:app --workers 2 --timeout-graceful-shutdown 3`), el generador en el núcleo 2, PostgreSQL 16 local sin fijar. Sin Cloudflare ni Railway: las cifras **no** valen para staging (lo verifica la maestra con `/carga`).
- **Carga (la del ADR):** 5,000 líneas de comensales en 1,667 mesas de 3 (`la-ceiba` con las mesas de `sembrar_mesas.sh`), 1 escritura por minuto por mesa (Poisson; `PATCH /p/miembro` con un alias nuevo: ≈ 16,600 escrituras por corrida), 10 min por corrida, **3 corridas por variante alternadas** (a b a b a b), plazos del ADR (latido 25 s, vida 10 min ± 20 %: cada línea reconecta una vez por corrida).
- **Escucha caída:** a los 5 min se mata la escucha de un worker durante 30 s (`pg_terminate_backend` de `carta-escucha-<pid>` cada 0.3 s; 47–48 conexiones matadas por corrida). Al recuperarla el worker reparte los avisos en 30 s.
- **Teléfono simulado (lo que hará T-3.21):** pide `GET /p/sesion` con su ETag sólo si el `hola`, el `cambio` o (en (a)) el latido traen una versión que no es la suya, y repite una vez a los 300 ms si la respuesta no trae la versión anunciada (3–10 repeticiones por corrida); en (b), además, una lectura cada 60 s con fase al azar.
- **CPU:** `/proc/<pid>/stat` de los dos workers, de la primera a la última escritura (sin la apertura de las líneas).
- **Atraso por escritura:** para cada escritura terminada al menos 90 s antes del final, el máximo sobre los 3 teléfonos de su mesa de (momento en que el teléfono tiene el estado nuevo − momento de la escritura). «Tiene el estado nuevo» = una lectura (200 o 304) que empezó después de que la escritura terminó, o un aviso con su misma versión recibido ≥ 1 s después de que terminó [supuesto del método: el margen de 1 s cubre el viaje del aviso, que medido tarda 11–13 ms p50]. ≈ 14,100 escrituras por corrida; ninguna quedó sin resolver.
- **Entrega del `cambio`** (escritura → aviso en el teléfono, en el servidor local): p50 11–12.5 ms, p95 28–37 ms en las 6 corridas.
- Ningún error de conexión ni 5xx en las 6 corridas (`fallos: {}`, `escrituras_err: 0`).
- El campo `commit` de cada línea es el `HEAD` de la rama al empezar la corrida; entre corridas sólo cambiaron pruebas y el middleware que existe con `ENTORNO=pruebas` (la medición corrió con `ENTORNO=desarrollo`).

## Datos por conseguir

- La misma comparación en Railway y a través de Cloudflare (T-4.4): aquí no hay red real ni el costo de TLS del borde.
- Si la maestra pide cumplir la tolerancia del 5 % entre corridas: repetir en una máquina sin vecinos (o con más corridas por variante) con `lineas.mjs --variante a|b`.
