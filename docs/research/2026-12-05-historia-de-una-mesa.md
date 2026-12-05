# Historia de una mesa: todo lo que escribe en la base, de que escanean a «mesa limpia» (5 de diciembre de 2026)

Archivo de datos: [`2026-12-05-historia-de-una-mesa.json`](2026-12-05-historia-de-una-mesa.json), salido de [`2026-12-05-historia-de-una-mesa.py`](2026-12-05-historia-de-una-mesa.py). Lo lee la página [`docs/informes/2026-12-05-historia-de-una-mesa/`](../informes/2026-12-05-historia-de-una-mesa/). Esta nota no lleva cifras: todas están en el JSON.

**Qué es.** La misma mesa de tres comensales de la [medición del 21 de noviembre](2026-11-21-disco-por-registro.md) (Ana, Beto y Carla), contada ahora de principio a fin con el esquema `0004_ciclo_de_la_mesa`: escanean y entran, ponen su nombre, ven el menú, arman su orden, confirman, sale la comanda, el mesero la atiende y la sirve, llaman al mesero, cierran su cuenta con propina, avisan «ya pagué», el mesero valida los pagos, la mesa queda pagada y luego limpia. Cada escritura lleva su categoría (mesa e identidad, pedido, cocina, servicio, cuenta y cobro, analítica, transitorios).

**Qué cambia frente a la medición del 21 de noviembre.**
1. Llega hasta «mesa limpia»: incluye las tablas y columnas del ciclo (`marca_ciclo`, `reparto_cargo`, columnas de cuenta de `miembro_sesion`, estados nuevos de `sesion_grupal`).
2. **Cuenta los UPDATE aparte.** Cada UPDATE deja la versión vieja de la fila en la página hasta el vacuum; si no es HOT (cambia una columna con índice), deja además una entrada nueva en cada índice. Se mide con `pageinspect` (bit `HEAP_HOT_UPDATED` de la versión vieja) y se comprueba con `pgstattuple`: el guion se detiene si las versiones muertas de cada tabla no son exactamente los UPDATE medidos (`comprobacion_updates` del JSON).
3. **Cuenta los avisos y los comprueba.** Una segunda conexión escucha `carta_mesa` y `carta_restaurante` (el disparador de T-3.0). Después de confirmar cada transacción, la conexión que escribe manda un `NOTIFY` centinela en un canal propio y el guion espera a recibirlo (llega después de todos los avisos anteriores de esa conexión), en vez de dormir un tiempo fijo. El recuento se compara con el esperado según los disparadores `tr_aviso_*` del catálogo (`pg_trigger`: eventos y columnas de `UPDATE OF`) y el guion se detiene si difiere.
4. Cada acción de la app es una transacción, como en el servicio; los id se generan en el guion para que quepa en una.
5. Tres experimentos en otras mesas: 500 líneas en una orden (decisión 1), una cancelación del personal y el rechazo de la base a cancelar en una orden que se arma (decisión 2), y filas de referencia de `solicitud_entrada` y `movimiento_cargo`.

**Medido y supuesto.** Los bytes, si un UPDATE fue HOT, las versiones muertas y los avisos son medidos. Qué filas escribe cada paso sale del código vigente (T-2.1, T-2.3, T-3.1) o es un **supuesto** de cómo lo escribirán T-3.2, T-3.3, T-3.4, T-3.8, T-3.10 y T-3.11, **que aún no existen**: cada operación lo dice en `origen`. Los eventos del servidor (`item_add`, `order_confirm`, `waiter_call`, `staff_*`) están en 01 §7 pero hoy nadie los escribe. Los platillos, los toques en el menú y las propinas son el ejemplo. La lista «datos por conseguir» del JSON dice cómo obtener lo que no se midió.

**Por qué no coincide con el 21 de noviembre.** Aquella mesa tenía 12 eventos inventados (4 por comensal) y paraba en la comanda; ésta escribe también los eventos que el servidor registrará en la Fase 3 y todo el ciclo de la cuenta. Las dos miden una mesa suelta: la capacidad del informe sigue usando el promedio a escala (índices deduplicados), como explica `diferencia_con_el_informe` de aquel JSON.

**Cómo regenerarlo** (desde la raíz del repositorio; PostgreSQL local con `pageinspect` y `pgstattuple`):

```bash
uv run python docs/research/2026-12-05-historia-de-una-mesa.py              # mide y borra su base al terminar
uv run python docs/research/2026-12-05-historia-de-una-mesa.py --conservar # deja la base para inspeccionarla
```

Crea una base nueva `carta_test_historia_<n>` en `127.0.0.1`, no toca ninguna otra y la borra al terminar con `dropdb --force` (también si se detiene), salvo con `--conservar`; por eso `base_de_medicion` del JSON nombra una base que ya no existe. La contraseña sale de `PGPASSWORD` o de `DATABASE_URL_SYNC` y nunca se imprime. La retención (03 §7) y las capacidades con archivo (04 §11) se leen de esos documentos; si cambian de forma, el guion se detiene.

**Reproducibilidad.** Dos corridas seguidas dan el mismo JSON salvo los uuid, las horas y los campos de `no_reproducibles` del experimento de 500 líneas: `segundos_solo_sql_local`, que depende de la máquina, y `versiones_muertas_al_terminar_pgstattuple`, que depende de cuándo poda la base las páginas (la revisión vio 16 y 51 en una corrida y 10 y 12 en otra, aun con el `VACUUM` previo). La página no muestra ninguno de los dos. El crecimiento de las tablas sí quedó estable con el `VACUUM` de las cuatro tablas justo antes del experimento (204,800 bytes en tres corridas de la revisión). Las páginas de PostgreSQL son de 8 KiB; las cifras de la página están en kB (1 kB = 1000 bytes).

**Lecciones de medición (para el próximo guion de este tipo).**
- Una fila que la misma transacción vuelve a cambiar (la orden recién abierta cuyo total se recalcula) ya no es la versión visible al confirmar: se mide con `pageinspect` **dentro** de la transacción, en cuanto se escribe.
- `pg_stat_user_tables` (`n_dead_tup`) llega con retraso: las versiones muertas se cuentan con `pgstattuple`, que lee las páginas.
- En PostgreSQL 16 la lista de TIDs de `bt_page_items` es `tids` (no `htids`), y asyncpg devuelve el tipo `"char"` (`typalign`) como bytes: se pide `::text`.
- Repetir 500 UPDATE de la misma fila no hace crecer la tabla: la poda HOT reusa la página. Lo que crece son las filas nuevas y sus índices.
- Para que ninguna cifra de una página se escriba a mano, cada cifra va en un `<span data-j="ruta" data-f="formato">` y un guion aparte (`comprobar.mjs`) la compara con el JSON original con su propio formateador y exige que no quede otro dígito en el texto.
