# Lo que cuestan las métricas del restaurante (T-4.6)

Escrito por `2026-12-22-metricas-del-restaurante.py` sobre PostgreSQL 16.16 (Ubuntu 16.16-0ubuntu0.24.04.1), base en `0014_analitica_en_dos_tablas`, en la máquina de la sesión de nube. Cada cifra es la mediana de 7 vueltas con la memoria caliente. **No es Railway:** sirve para comparar formas y ver qué índice usa cada consulta, no como latencia de producción.

**El volumen.** 730 días de historial de 11 restaurantes: uno de 40 mesas (87,600 sesiones y 175,200 comandas) y diez de 6 mesas (13,140 sesiones y 26,280 comandas) cada uno. Por mesa y día, 3 grupos de 3 personas con 2 comandas de 3 piezas [supuesto]. En total: 219,000 filas en `sesion_grupal`, 657,000 filas en `miembro_sesion`, 657,000 filas en `visita_analitica`, 438,000 filas en `comanda`, 1,314,000 filas en `item_orden`, 803,000 filas en `conteo_platillo_dia`.

## Cada consulta (`EXPLAIN (ANALYZE, BUFFERS)`)

| Restaurante | Días | Consulta | Tiempo | Tablas que lee enteras |
|---|---|---|---|---|
| 40 mesas | 7 | Las tres cuentas | 75 ms | ninguna |
| 40 mesas | 7 | M1–M4 | 42 ms | ninguna |
| 40 mesas | 7 | G1 | 36 ms | ninguna |
| 40 mesas | 7 | Platillos (reporte) | 46 ms | ninguna |
| 40 mesas | 7 | Entradas por hora (reporte) | 22 ms | ninguna |
| 40 mesas | 92 | Las tres cuentas | 102 ms | `miembro_sesion`, `sesion_grupal` |
| 40 mesas | 92 | M1–M4 | 290 ms | ninguna |
| 40 mesas | 92 | G1 | 75 ms | ninguna |
| 40 mesas | 92 | Platillos (reporte) | 177 ms | `comanda_orden` |
| 40 mesas | 92 | Entradas por hora (reporte) | 67 ms | `miembro_sesion`, `sesion_grupal` |
| 6 mesas | 7 | Las tres cuentas | 35 ms | ninguna |
| 6 mesas | 7 | M1–M4 | 10 ms | ninguna |
| 6 mesas | 7 | G1 | 22 ms | ninguna |
| 6 mesas | 7 | Platillos (reporte) | 28 ms | ninguna |
| 6 mesas | 7 | Entradas por hora (reporte) | 13 ms | ninguna |
| 6 mesas | 92 | Las tres cuentas | 34 ms | ninguna |
| 6 mesas | 92 | M1–M4 | 69 ms | ninguna |
| 6 mesas | 92 | G1 | 27 ms | ninguna |
| 6 mesas | 92 | Platillos (reporte) | 49 ms | ninguna |
| 6 mesas | 92 | Entradas por hora (reporte) | 17 ms | ninguna |

La más lenta tarda 290 ms y el plazo por sentencia de la ruta es de 2,000 ms (`PLAZO_SENTENCIA_MS`). Una tabla leída entera es una elección del planificador cuando el rango toca una parte grande de ella; el filtro por restaurante va siempre. `categoria_menu` no se cuenta: cabe en pocas páginas.

### Los platillos, antes y después de la revisión

Antes la consulta entraba a `conteo_platillo_dia` por el día y descartaba los conteos de los demás restaurantes; ahora entra por los platillos del restaurante y la llave `(platillo_id, dia)`.

| Restaurante | Días | Antes: filas de conteo leídas (usadas) | Antes: tiempo | Hoy: filas leídas (usadas) | Hoy: tiempo |
|---|---|---|---|---|---|
| 40 mesas | 7 | 7,700 (700) | 47 ms | 700 (700) | 46 ms |
| 40 mesas | 92 | 101,200 (9,200) | 170 ms | 9,200 (9,200) | 177 ms |
| 6 mesas | 7 | 7,700 (700) | 24 ms | 700 (700) | 28 ms |
| 6 mesas | 92 | 101,200 (9,200) | 63 ms | 9,200 (9,200) | 49 ms |

## Cada llamada, hoy y con dos índices que no existen

Los dos índices (`sesion_grupal (restaurante_id, inicio)` y `comanda (restaurante_id, creada_en)`) se crean en una transacción que se deshace.

| Restaurante | Llamada | Hoy: mediana (peor) | Con los índices |
|---|---|---|---|
| 40 mesas | La tarjeta del panel | 78 ms (96) | 29 ms (33) |
| 40 mesas | La ruta con 92 días | 537 ms (602) | 380 ms (404) |
| 40 mesas | El reporte de una semana | 316 ms (374) | 102 ms (125) |
| 6 mesas | La tarjeta del panel | 49 ms (51) | 17 ms (19) |
| 6 mesas | La ruta con 92 días | 164 ms (171) | 78 ms (82) |
| 6 mesas | El reporte de una semana | 133 ms (152) | 53 ms (63) |

## Un operador que lo pide en bucle

La API con dos workers en dos núcleos. El dueño del restaurante de 40 mesas pide 92 días con 150 peticiones a la vez durante 20 s, sin pausa. A la vez, otra cuenta pide `GET /admin/restaurantes` cada 100 ms y nueve más miran su tarjeta cada 2.5 s. «Fallos» es toda respuesta que no fue 200.

| Código | Lista de restaurantes: p50 / p95 | Fallos | La tarjeta de los demás: p50 / p95 | Fallos | Lo que recibió quien abusa |
|---|---|---|---|---|---|
| Antes | 6,542 ms / 6,630 ms | 3 de 4 | 6,276 ms / 8,708 ms | 17 de 27 | 200: 87, 503: 407 |
| Sólo con el turno | 92 ms / 543 ms | 0 de 65 | 2,683 ms / 3,950 ms | 33 de 36 | 200: 86, 503: 1,093 |
| Hoy (turno y límite) | 329 ms / 942 ms | 0 de 35 | 672 ms / 4,260 ms | 0 de 54 | 200: 12, 429: 6,427, 503: 48 |

«Sólo con el turno» es el código de hoy sin el límite por operador: quien abusa llena la fila de espera y a los demás les toca el 503.
