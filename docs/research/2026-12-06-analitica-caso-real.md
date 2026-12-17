# La analítica en un caso real (6 de diciembre de 2026)

Generado por [`2026-12-06-analitica-caso-real.py`](2026-12-06-analitica-caso-real.py); datos en [`2026-12-06-analitica-caso-real.json`](2026-12-06-analitica-caso-real.json) (lo que lee la página `docs/informes/2026-12-06-analitica-caso-real/`). **Este archivo no lleva cifras**: todas viven en el JSON.

**Qué es.** Un servicio completo de La Ceiba (el día típico del perfil «mediano» de `2026-11-13-simulador-de-uso.py`), escrito dos veces: por el camino real de la app (la API sobre `httpx`, sin ningún INSERT a mano) y, con los mismos comensales, en la forma de cada propuesta de reducción de analítica. Se mide cuánto pesa, cuánto trabajo cuesta, qué preguntas responde y cuántos restaurantes caben en el disco que se paga.

**Qué respondió la investigación a «¿cuál fue la propuesta?».** No hubo una sola. En los documentos hay cuatro formas de guardar menos que se excluyen entre sí (`2026-11-14-recursos-y-palancas.md` §3 y §4): contar por día; guardar lo crudo sólo unos días y después sólo el conteo; una fila por visita (idea de Calvin, 17 de noviembre, fila de 04 §11) y esa fila más un conteo diario de platillos. Aparte está la decisión del historial del plan gratuito, que no es de analítica. La comparación registro por registro del 21 de noviembre es `2026-11-21-disco-por-registro.md`.

**Escenarios medidos:** `hoy`, `contar_por_dia`, `cruda_7_dias_y_conteo`, `fila_por_visita`, `fila_por_visita_y_platillo`, más la variante `contar_por_dia_con_ids` (contadores a prueba de lotes reintentados: una tabla de identificadores de lote de las últimas 24 h).

**Operación medida:** las tablas de la visita, `marca_ciclo` (las del ciclo completo: entre dos visitas el guion hace lo que hace hoy el personal, con los servicios reales de `ciclo.py` y `comanda.py`: servir las rondas, cerrar las cuentas, validar cada pago y «mesa limpia»; cuántas son sale de `operacion.marca_ciclo_filas` del JSON) y, aparte, `clave_idempotencia` (se purga a las 24 h: pesa un día). Desde T-3.18 ningún reloj cierra la mesa; antes (`r1` del 6 de diciembre) el guion la vaciaba con `sesion.cerrar_inactivas` y sólo quedaba la marca de la entrada, así que la operación medida entonces estaba corta (lo que cambió está en la fila del 17 de diciembre de 04 §11).

**Las métricas M1–M5:** todas se pueden calcular desde la operación; el plan vigente (AC-24.1 a AC-24.3, T-4.6) las planea sobre eventos, así que pasarlas a la operación forma parte de la decisión.

**Método (detalle en la cabecera del generador).**
1. Base nueva `carta_test_analitica_<n>`, migrada con `alembic upgrade head` y sembrada con `scripts/seed.py`.
2. Camino real: `POST /p/sesion/entrar`, `/p/eventos` (los lotes los arma la regla de `frontend/src/comensal/analitica/cola.ts`), `/p/orden/items` y `/p/orden/confirmar`.
3. Réplica con identificadores fijos (`uuid5`) de cada forma. La de «hoy» se compara con lo que escribió la API en todas las columnas salvo los identificadores y la hora (`camino_real.replica.columnas_comparadas`), en tamaño de tupla y en huellas de red distintas; si no coincide el guion se detiene.
4. Espacio: tras `VACUUM FULL` y `REINDEX`, suma de las tuplas del montón y de las entradas de las hojas de cada índice, con 1 día, 30 días y 390 días (13 meses) de visitas.
5. Trabajo: el día 30 en régimen, una transacción por solicitud; viajes a la base, filas escritas y WAL con `pg_walinspect` (sólo las transacciones propias y sin imágenes de página completa). Cada forma se escribe dos veces sobre copias iguales y el guion se detiene si la bitácora difiere más que la tolerancia.
6. Capacidad: `cabenEnVolumen` del modelo (`2026-11-14-modelo-de-escenarios.mjs`) con `2026-12-06-analitica-caso-real-capacidad.mjs`; nada de cifras copiadas.

**Supuestos (todos en `supuestos` del JSON, con su origen y cómo conseguir el dato real):** el comportamiento de los comensales (platillos que miran, búsquedas, filtros, visitas que piden, popularidad de los platillos, tiempo en el menú), que todos los días son iguales y que ningún teléfono pierde su fila.

**Qué no hace.** No toca `app/`, `frontend/src/` ni `migrations/`; no decide nada: la recomendación de la página está marcada como de la investigación.

## Cómo regenerar

```bash
uv run python docs/research/2026-12-06-analitica-caso-real.py          # ~30 s; deja la base carta_test_analitica_<n>
python3 -I docs/informes/2026-12-06-analitica-caso-real/generar.py
NODE_PATH=$(npm root -g) node docs/informes/2026-12-06-analitica-caso-real/comprobar.mjs
```

El guion **no borra** su base de medición (una base con nombre propio no estorba y `dropdb` puede estar bloqueado en la sesión); al terminar imprime el comando para quitarla. Dos corridas dan el mismo JSON **salvo la bitácora (WAL)**, que varía menos que `determinismo.tolerancia_wal`; `python docs/research/2026-12-06-analitica-caso-real.py --comparar a.json b.json` lo comprueba. `2026-12-06-analitica-caso-real-medicion-bruta.json` (tamaños físicos y nombre de la base) cambia de nombre en cada corrida y **no se compara**.
