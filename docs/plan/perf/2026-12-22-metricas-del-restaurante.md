# Lo que cuestan las métricas del restaurante (T-4.6)

Escrito por `2026-12-22-metricas-del-restaurante.py` sobre PostgreSQL 16.16 (Ubuntu 16.16-0ubuntu0.24.04.1), base en `0014_analitica_en_dos_tablas`, en la máquina de la sesión de nube. Cada cifra es la mediana de 7 vueltas con la memoria caliente. **No es Railway:** sirve para comparar formas y ver qué índice usa cada consulta, no como latencia de producción.

**El volumen.** 730 días de historial de 11 restaurantes: uno de 40 mesas (87,600 sesiones y 175,200 comandas) y diez de 6 mesas (13,140 sesiones y 26,280 comandas) cada uno. Por mesa y día, 3 grupos de 3 personas con 2 comandas de 3 piezas [supuesto]. En total: 219,000 filas en `sesion_grupal`, 657,000 filas en `miembro_sesion`, 657,000 filas en `visita_analitica`, 438,000 filas en `comanda`, 1,314,000 filas en `item_orden`, 803,000 filas en `conteo_platillo_dia`.

## Cada consulta (`EXPLAIN (ANALYZE, BUFFERS)`)

| Restaurante | Días | Consulta | Tiempo | Tablas que lee enteras |
|---|---|---|---|---|
| 40 mesas | 7 | Las tres cuentas | 76 ms | ninguna |
| 40 mesas | 7 | M1–M4 | 34 ms | ninguna |
| 40 mesas | 7 | G1 | 36 ms | ninguna |
| 40 mesas | 7 | Platillos (reporte) | 49 ms | ninguna |
| 40 mesas | 7 | Entradas por hora (reporte) | 21 ms | ninguna |
| 40 mesas | 92 | Las tres cuentas | 103 ms | `miembro_sesion`, `sesion_grupal` |
| 40 mesas | 92 | M1–M4 | 326 ms | ninguna |
| 40 mesas | 92 | G1 | 73 ms | ninguna |
| 40 mesas | 92 | Platillos (reporte) | 143 ms | `comanda_orden` |
| 40 mesas | 92 | Entradas por hora (reporte) | 54 ms | `miembro_sesion`, `sesion_grupal` |
| 6 mesas | 7 | Las tres cuentas | 33 ms | ninguna |
| 6 mesas | 7 | M1–M4 | 9 ms | ninguna |
| 6 mesas | 7 | G1 | 17 ms | ninguna |
| 6 mesas | 7 | Platillos (reporte) | 24 ms | ninguna |
| 6 mesas | 7 | Entradas por hora (reporte) | 12 ms | ninguna |
| 6 mesas | 92 | Las tres cuentas | 47 ms | ninguna |
| 6 mesas | 92 | M1–M4 | 52 ms | ninguna |
| 6 mesas | 92 | G1 | 26 ms | ninguna |
| 6 mesas | 92 | Platillos (reporte) | 66 ms | ninguna |
| 6 mesas | 92 | Entradas por hora (reporte) | 18 ms | ninguna |

La más lenta tarda 326 ms y el plazo por sentencia es de 2,000 ms (`PLAZO_SENTENCIA_MS`). Una tabla leída entera es una elección del planificador cuando el rango toca una parte grande de ella; el filtro por restaurante va siempre. `categoria_menu` no se cuenta: cabe en pocas páginas.

## Cada llamada, hoy y con dos índices que no existen

Los dos índices (`sesion_grupal (restaurante_id, inicio)` y `comanda (restaurante_id, creada_en)`) se crean en una transacción que se deshace.

| Restaurante | Llamada | Hoy: mediana (peor) | Con los índices |
|---|---|---|---|
| 40 mesas | La tarjeta del panel | 90 ms (109) | 29 ms (31) |
| 40 mesas | La ruta con 92 días | 488 ms (585) | 271 ms (363) |
| 40 mesas | El reporte de una semana | 275 ms (322) | 101 ms (122) |
| 6 mesas | La tarjeta del panel | 38 ms (53) | 13 ms (32) |
| 6 mesas | La ruta con 92 días | 147 ms (158) | 60 ms (79) |
| 6 mesas | El reporte de una semana | 123 ms (141) | 50 ms (61) |
