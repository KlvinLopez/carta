# La analítica en dos tablas, medida (T-4.28, ADR-022)

Generado por `2026-12-22-analitica-dos-tablas.py` (versión `2026-12-22-r1`) sobre PostgreSQL 16.16 (Ubuntu 16.16-0ubuntu0.24.04.1), con la base en
`0014_analitica_en_dos_tablas`. Las cifras salen de `2026-12-22-analitica-dos-tablas.json`: este archivo lo escribe el guion.

## Qué se midió

Un restaurante como La Ceiba (`scripts/seed.py`) con el comportamiento del 6 de diciembre
(`2026-12-06-analitica-caso-real.py`): 60 visitas y 156 comensales al día,
21 platillos en el menú y meses de 30 días. **El comportamiento es supuesto**
(`supuestos` del JSON, con su origen y cómo conseguir el dato real); los bytes, las filas y los viajes son medidos.

- **La visita** (`visita_analitica`): una fila por comensal y día del restaurante, con la familia del navegador y sin segundos.
- **El conteo** (`conteo_platillo_dia`): una fila por platillo abierto y día.
- **Los lotes recientes** (`lote_analitica`): viven 24 h, así que pesan un día:
  528 lotes, 0.07 MB.

El día 0 pasó por la API real: 156 entradas con la llave y 528 lotes con su
`lote_id`, en la zona `America/Mexico_City`. La réplica de ese día es idéntica a lo que escribió la API, miembro por miembro y
platillo por platillo, con las mismas tuplas y los mismos bytes. `evento_analitica` quedó sin filas.

Viajes a la base por lote: 4 en 217 y 6 en 311 (los de 6 abren algún platillo: leen los platillos válidos y suman al conteo). `commit` por
lote: 1 en 528.

## El peso

| historia | visitas | bytes de la visita | conteos | bytes del conteo | total con los lotes |
|---|---|---|---|---|---|
| 1 día | 156 | 0.02 MB | 21 | 0.00 MB | 0.09 MB |
| 1 mes | 4,680 | 0.53 MB | 629 | 0.07 MB | 0.66 MB |
| 13 meses | 60,840 | 6.83 MB | 8,176 | 0.91 MB | 7.81 MB |
| 24 meses | 112,320 | 12.61 MB | 15,094 | 1.68 MB | 14.36 MB |

A 13 meses pesa **7.81 MB**, el 87.9% del techo de 8.88 MB del ADR-022 (la forma
`fila_por_visita_y_platillo` medida el 6 de diciembre, que llevaba restaurante y segundos). **Cabe: sí.**
La visita ocupa 112.3 bytes por fila (montón e índices). Con la retención del ADR-022
(24 meses) pesa 14.36 MB.

## Cómo se mide

`bytes_de_tabla` del guion del 6 de diciembre: tras `VACUUM FULL` y `REINDEX`, la suma de las tuplas del montón y de las entradas
de las hojas de cada índice (alineadas a 8, más 4 del puntero de línea). No cuenta encabezados de página ni nodos internos.
`pg_total_relation_size` va en `2026-12-22-analitica-dos-tablas-medicion-bruta.json` y no se compara entre corridas.

## Cómo se vuelve a correr

`uv run python docs/research/2026-12-22-analitica-dos-tablas.py` desde la raíz, con PostgreSQL local. Crea una base `carta_test_analitica_<n>` nueva y no
la borra. `--informe` sólo reescribe este archivo desde el JSON.
