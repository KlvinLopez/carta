---
name: migracion
description: Lista de comprobación para escribir o cambiar una migración de Alembic en Carta (tablas, índices, CHECK, triggers de invariantes, downgrade) y la prueba que la valida contra el esquema real. Úsala antes de tocar migrations/ o app/db/models.py, o cuando el usuario diga "/migracion", "nueva migración", "agrega una columna".
---

# /migracion — una migración que la revisión no rompa

> Lo que aprendió T-0.2: tres revisores rompieron la primera versión con SQL real. Todo lo de abajo
> salió de ahí y lo comprueba `tests/unit/test_modelos.py`.

## 1. Antes

1. El esquema está en `docs/plan/03_Datos_v1.md`. Si tu cambio no está ahí, primero el documento (y fila en `04 §11`).
2. Modelo (`app/db/models.py`, `Mapped[]`) y migración se escriben **los dos a mano** y deben coincidir; `alembic revision --autogenerate` sólo sirve de borrador para comparar.
3. Sin base en producción (Fase 0): la migración `0001_base_v1` se edita en sitio. Con base en producción: una migración nueva `NNNN_descripcion.py` con `downgrade()` completo.
4. **Rollback a `v0.1.0` (T-3.22):** si tu migración amplía un CHECK de 0003 (un estado nuevo) o añade un valor a un tipo enumerado, amplía `deploy/rollback/v0.1.0.sql` y `tests/integration/test_rollback_v010.py`; `test_solo_cambiaron_los_check_que_el_archivo_corrige` y `test_ningun_tipo_enumerado_gano_valores_despues_de_0003` fallan hasta que lo hagas. Lo mismo si tu servicio escribe un estado que `v0.1.0` no conoce.
   **Y a `v0.2.0` (T-4.62), con su propio archivo:** esa versión conoce hasta `0004`. Un estado nuevo de mesa o de comensal, un CHECK de una tabla que ya leía o un valor de tipo enumerado hacen fallar `test_cada_estado_de_hoy_tiene_su_caso` (`tests/integration/test_rollback_v020.py`): decide qué ve `v0.2.0` con esa fila **corriendo su código** (`servidor` y `Telefono` de `tests/rollback_pruebas.py`), no leyéndolo. **Un archivo de rollback toca lo mínimo que destraba:** «normalizar» también a los comensales borraba propinas y pagos validados y dejaba rondas sin salir. Lo que no se arregla con datos va a `deploy/README.md` §4, con lo que ve el restaurante. **Cada valor de un `IN (…)` del archivo tiene su mesa en `_montar`:** sin ella, quitarlo pasa las pruebas y la respuesta dice 0 cuando sí falta algo.

## 2. Al escribir el DDL

- **Toda FK con `ON DELETE CASCADE` o `SET NULL` lleva un índice** cuya primera columna es la FK; los parciales no cuentan.
- **Toda FK toma la fila del padre `FOR KEY SHARE` al insertar (T-4.49).** Quien bloquee a ese padre para contar o serializar usa `FOR NO KEY UPDATE` (`with_for_update(key_share=True)`); `FOR UPDATE` a secas detiene a todas sus hijas y se abraza con quien ya tenga otra fila. El completo es para borrar el padre o cambiar una columna de un índice único (`mesa.codigo_publico`). Al bajar un candado, busca qué `INSERT` ajeno esperaba gracias a él y dale su propia protección (`ON CONFLICT`).
- **CHECK de dominio en la base**, con nombre `ck_<tabla>_<qué>`: rangos, listas JSONB (`jsonb_typeof(...) = 'array'`), cadenas no vacías, formatos (`~ '^#[0-9A-Fa-f]{6}$'`), estados terminales con su marca de tiempo. Pydantic valida la entrada; la base es la última línea.
- **Baja lógica (regla dura 9):** nada de `UNIQUE (restaurante_id, nombre)`. Índice único parcial `WHERE activo` sobre `lower(btrim(nombre))`. Quien busque «la que ya tiene ese nombre» usa esa misma expresión en SQL a los dos lados, nunca `.strip().lower()` de Python (T-4.49): difieren con «İ», una sigma final y, según el `LC_CTYPE` de la base, con cualquier acento.
- **Tipos enumerados:** se crean y borran explícitamente (`postgresql.ENUM(..., create_type=False)` + `tipo.create()` / `tipo.drop()`).
- **Triggers de invariantes** (`fn_*` + `tr_*`):
  - `SET search_path = pg_catalog, public` en la función (una tabla temporal no debe suplantar a la real);
  - en UPDATE vigila la fila de **OLD y de NEW** (mover un ítem de orden es un UPDATE);
  - si la invariante depende de otra fila, léela con **`FOR SHARE`** para que una escritura concurrente te haga esperar;
  - si la relación se puede romper desde el padre (cambiar `sesion_id`), haz el padre inmutable con `BEFORE UPDATE OF columna`;
  - si borrar en cascada saltaría la invariante, `BEFORE DELETE` en el padre.
- `downgrade()` en orden inverso: triggers → funciones → tablas (hijas antes que padres) → tipos. Tras bajar no debe quedar nada nuestro en `public`.
- **Consistencia de inquilino (INV-10, `0002`):** una FK hacia un padre con `restaurante_id` es compuesta, `(x_id, restaurante_id) → padre(id, restaurante_id)`, y el padre lleva `UNIQUE (id, restaurante_id)`. Si la acción es `SET NULL`, escríbela **`SET NULL (x_id)`** (PostgreSQL 15+): a secas anula también `restaurante_id` (NOT NULL) y el borrado del padre falla. En el modelo: `ForeignKeyConstraint` en `__table_args__` (helper `_fk_inquilino`) y relaciones con `primaryjoin="... == foreign(Hijo.x_id)"`, o el ORM querría escribir `restaurante_id` desde dos relaciones. SQLAlchemy 2.1 refleja `SET NULL (x_id)` y `compare_metadata` lo distingue de `SET NULL`. Tabla nueva con `restaurante_id` y FK a otro padre del restaurante: compuesta desde el primer día.
- **Con base en producción (desde `0003`):** `ADD CONSTRAINT ... FOREIGN KEY` y `CHECK` con `NOT VALID` y después `VALIDATE CONSTRAINT` (este último sólo toma `SHARE UPDATE EXCLUSIVE` y no bloquea escrituras). `migrations/env.py` ya fija `lock_timeout = '10s'` y `statement_timeout = '5min'`: una migración encolada detrás de una consulta larga falla y `predespliegue.py` sale ≠ 0, en vez de bloquear producción.
- **Un CHECK nuevo sobre filas que ya existen (T-4.55, `0017`):** antes de crearlo, un `UPDATE … WHERE <lo que no cabe>` que mueva **sólo lo imprescindible** (una fila que ya cumple no cambia), porque una sola fila que falle detiene el despliegue. Escribe en el docstring la tabla «qué había → qué queda» y pruébala con `base_desechable` desde la revisión anterior, con una fila en cada borde (el último que cabe, el primero que no y el máximo del tipo): `tests/integration/test_migracion_sin_movimiento.py`.
- **Sólo expansión mientras haya producción (T-3.0, `0004`):** un rollback del código deja la base por delante. Estados nuevos = CHECK ampliado (nunca renombrar uno viejo: «limpia» siguió siendo `cerrada`); índice único parcial que cambia de predicado = crear `<nombre>_nuevo`, borrar el viejo y renombrar (nunca queda sin índice); `downgrade()` devuelve las filas con estados nuevos a uno viejo antes de restaurar el CHECK. Escribe en el commit una línea por cambio con por qué el código viejo no lo nota.
- **Vaciar o dejar de escribir una columna en una expansión (T-4.28, `0014`):** el código de antes la sigue escribiendo durante el despliegue y tras un Rollback, y un `UPDATE … SET c = NULL` deja la versión vieja de cada fila en el archivo de la tabla. Vacía con `ALTER COLUMN c TYPE <el mismo> USING NULL::<tipo>` (reescribe la tabla: archivo nuevo) y, **después** (su `WHEN` usa la columna: con el disparador ya creado el `ALTER` falla), un `BEFORE INSERT OR UPDATE OF c … WHEN (NEW.c IS NOT NULL)` que la anule, en la misma transacción: no queda hueco. Prueba de integración con una inserción del código viejo sin confirmar y otra que llega mientras migra (`test_0014_vacia_la_huella_…`), y que `pg_relation_filenode` cambió.
- **Lo que barre o bloquea una tabla va antes de las FK hacia tablas calientes** (ronda de T-4.28): una FK nueva toma `SHARE ROW EXCLUSIVE` sobre el padre (`miembro_sesion`, `platillo`) hasta el `commit`; si después viene una reescritura o un `UPDATE` grande, unirse a una mesa o editar el menú esperan todo ese tiempo. Las tablas nuevas con FK, al final de `upgrade()`.
- **Esperar un candado desde la prueba:** `pg_stat_activity` dentro de una misma transacción devuelve siempre la misma foto; cierra la transacción en cada vuelta y filtra `datname = current_database()`.
- **«Sólo cambia esta columna» en un trigger:** compara `to_jsonb(NEW) - ARRAY[...]` con `to_jsonb(OLD) - ARRAY[...]` (INV-3 ajustada, `marca_ciclo` inmutable): una columna futura queda protegida sin tocar el trigger.
- **Siembra por restaurante** (ajustes, permisos): `AFTER INSERT` en `restaurante` (`tr_restaurante_siembra`) y un `INSERT ... SELECT` en la migración para los existentes; así también la cumple el código viejo.
- **Tabla nueva:** clasifícala en `tests/integration/test_disparador_avisos.py` (`OBSERVADAS` o `EXCEPCIONES` con su porqué); si la ve una mesa o el personal, su `tr_aviso_<tabla>` y su rama en `fn_avisar_cambio` (si no, la función lanza «Tabla sin canal»). Para sumar la rama sin copiar las 70 líneas de la función, edita su texto vivo en un bloque `DO` (`pg_get_functiondef` + `replace`, comprobando que el ancla aparece una vez; `0007`): `op.get_bind()` es `None` en `alembic upgrade --sql` y `test_la_url_no_pasa_por_el_ini_de_alembic` lo corre así.
- **Tabla nueva, ¿guarda historial? (INV-4, T-4.38):** ponla en una de las tres partes de 03 §5.1 y en su lista de `tests/borrado_pruebas.py`. Si lleva candado, su migración crea `tr_borrado_<tabla>` (`BEFORE DELETE`, por fila) y `tr_vaciado_<tabla>` (`BEFORE TRUNCATE`, por sentencia) sobre `fn_sin_borrado_fisico('se dan de baja' | 'son historial')`, como `0015`; si la aplicación le quita filas al trabajar pero nunca la vacía, sólo el segundo (`'se quitan una a una'`). Un trigger nuevo que rechace un `DELETE` con historial deja pasar con `fn_puerta_de_borrado()`: si no, la purga y la semilla se quedan atoradas en él. Una migración que tenga que borrar filas con historial abre la puerta con `SET LOCAL` y la cierra al terminar: toda la subida es una transacción.
- **Candados sobre varias tablas calientes (T-4.38):** pedirlos uno a uno con la API trabajando acaba en un abrazo mortal con quien ya escribió en la última y va por la primera, y PostgreSQL mata a cualquiera de los dos (medido con escrituras adversas: fallan 8 de 16 subidas y mueren 34 escrituras; 04 §11). Tómalos todos al principio en intentos cortos que se sueltan enteros y que empiezan por la tabla que faltó: `SQL_CANDADOS` de `0015`, también en `downgrade()`. Los intentos no sueltan lo que tomó una revisión anterior de la misma subida.
- **Un intento más corto que `deadlock_timeout` (1 s) nunca le gana a un autovacuum (T-4.38):** PostgreSQL sólo lo cancela cuando la espera pasa de ahí. Con intentos de 800 ms como mucho, `0015` se rendía a los 10 s sin tráfico que lo explicara. Por eso, si la tabla que faltó la tiene uno (`ShareUpdateExclusiveLock` en `pg_locks`), espera hasta 1.5 s por ella sola y **la suelta en cuanto la consigue**, antes de volver a los intentos cortos. Seguir con las demás mata a quien se formó detrás: ya lleva casi su segundo esperando y puede tener una de ellas (nueve 500 con la API y los robots).
- **Las revisiones pendientes suben en una sola transacción, y así se queda:** `transaction_per_migration=True` deja sin plazos y sin candado desde la segunda revisión, sin ningún error (comentario de `migrations/env.py`). Un salto de muchas revisiones se publica con los restaurantes cerrados.
- **Al medir una migración con carga, el control tiene que ser distinto** (T-4.38): un `sed` que no encontró su línea dejó el «sin candados» igual al «con» y las cifras coincidían. Haz `diff` de las dos copias antes de medir, y comprueba en cada vuelta que la bajada entró: si no, la subida siguiente no hace nada y cuenta como buena.
- **¿El código publicado aguanta un disparador que rechaza? (T-4.38):** corre las pruebas de cada etiqueta (`git archive`, sin su `upgrade head`) contra una base en la revisión anterior y otra en la nueva. Sus propias limpiezas chocan con el candado y dejan restos que hacen fallar a otras: en una tercera base, cambia la función para que **anote** (`RAISE LOG` con `current_query()`) en vez de rechazar. Tiene que fallar lo mismo que en la anterior, y ninguna consulta anotada puede salir de su `app/`.
- **Avisos de una tabla que alguien de fuera puede escribir** (T-4.23: los intentos de cifras de `llave_mesa`): `UPDATE OF` sólo las columnas que la línea lee y `WHEN (NEW.…)` para las filas que alguna línea ve; si no, un guion hace releer el piso a todo el personal. Prueba en `test_disparador_avisos.py` que lo demás **no** avisa, y copia el `WHEN` de `pg_get_triggerdef` para `TRIGGERS` (`(((new.dada_por)::text <> 'comensal'::text))`).
- **Una línea que empieza a leer una tabla que era excepción** (T-3.7: la del panel lee `operador_restaurante` para revalidar al dueño) la obliga a avisar: pásala a `OBSERVADAS` en `test_disparador_avisos.py` con su escritura de prueba, añade su rama y su `tr_aviso_<tabla>` en una migración de expansión (`0008_aviso_operador`) y la fila de 03 §2.4; si no, `test_lo_que_leen_las_lineas_avisa` falla.
- **`UPDATE OF columna` no ve lo que escribe un trigger `BEFORE`** (T-3.12): si una columna la llena otro trigger, su aviso va en un `AFTER UPDATE ... WHEN (OLD.c IS DISTINCT FROM NEW.c)`, que sí ve la fila final.
- **Un ajuste de transacción para un trigger** (`set_config('carta.x', 'si', true)`) se apaga después de la escritura que lo necesita: un `RELEASE SAVEPOINT` lo conserva, y en las pruebas (transacción por prueba) se filtraría al resto de la prueba (`sesion.mover_actividad_sin_accion`).
- **Un trigger «redundante» no se quita sin la prueba que lo demuestre:** T-1.1 retiró `tr_sesion_restaurante_inmutable` porque «la FK compuesta hacia `mesa` ya lo impide», y cambiar `mesa_id` y `restaurante_id` en la misma sentencia la satisfacía. Antes de dar por cubierta una invariante por otra restricción, prueba el `UPDATE` que cambia **todas** las columnas de la clave a la vez.
- **Migración nueva sobre una ya publicada:** su propia prueba de bajar a la anterior y volver (`test_0002_baja_a_0001_y_vuelve_a_subir`), comprobando el texto exacto de lo que restaura (`pg_get_constraintdef`).

## 3. Alembic y la URL

- La URL de conexión **nunca pasa por `alembic.ini`** (`config.set_main_option`): ConfigParser interpreta `%` y una contraseña con `%40` rompe `upgrade head`. `migrations/env.py` crea el motor con `create_async_engine(URL, poolclass=NullPool)`.
- Las pruebas apuntan a otra base con `-x url=...`.

## 4. La prueba (`tests/unit/test_modelos.py`)

`compare_metadata` **no ve** CHECK, el `WHERE` de los índices parciales, el método (GIN) ni los triggers. Por eso la prueba lee el catálogo aparte. Al cambiar el esquema, actualiza:

| Qué cambió | Dónde en la prueba |
|---|---|
| Índice parcial | `PREDICADOS` (texto exacto de `pg_get_expr`; cópialo de la base) y, si es único, `INDICES_UNICOS_PARCIALES` |
| Trigger | `TRIGGERS` (texto exacto de `pg_get_triggerdef`) y `FUNCIONES_DE_TRIGGER` |
| Tabla con candado de borrado (T-4.38) | `tests/borrado_pruebas.py` (los disparadores de `TRIGGERS` salen de ahí) y las tablas de 03 §5.1; una fila suya en `_poblar` de `tests/integration/test_borrado_fisico.py` |
| CHECK | el nombre debe existir en el modelo (`CheckConstraint(..., name=...)`); si es de invariante, `FRAGMENTOS_CHECK`; una fila en `CASOS_CHECK` con un valor inválido |
| Tabla | `TABLAS_V1` y el escenario (`escenario`) si hace falta para las pruebas de datos; si va sin candado de borrado, `SIN_CANDADO` de `tests/borrado_pruebas.py` y su fila en 03 §5.1 |
| FK compuesta de INV-10 | `FK_INQUILINO` (texto exacto) y, si el padre es nuevo, `PADRES_INQUILINO` |
| CHECK de «un autor» (`num_nonnulls(…_por_personal_id, …_por_usuario_id) <= 1`) en una tabla con `fn_autores_de_la_sesion` | **no** en `CASOS_CHECK`: el disparador `BEFORE` rechaza antes al usuario que no es operador y la prueba pasaría por otra razón. Pruébalo en integración con un operador real y comprueba el **nombre** de la restricción en el error (`tests/integration/test_autores_comanda.py`, T-4.19) |
| Invariante (comportamiento) | `tests/integration/test_invariantes.py`: el caso que la viola **y** el legítimo que pasa, con `@pytest.mark.ac` |

## Verificar

```bash
uv run alembic upgrade head && uv run alembic downgrade -1 && uv run alembic upgrade head
uv run pytest -q tests/unit/test_modelos.py
```

El guard de Bash bloquea `alembic downgrade base` fuera de pruebas; contra la base local usa `downgrade -1` las veces necesarias. También bloquea cualquier comando cuyo texto contenga la llamada prohibida de la regla 3, aunque sea un script de exploración del scratchpad: escríbelo con Write y crea las tablas con DDL crudo.

Si cambias una migración que ya aplicaste en local (o la mutas a mano para comprobar que una prueba falla), la base queda con restos que su `downgrade` no conoce: quítalos a mano (`DROP TRIGGER ...`) y rehaz bajar/subir en `carta_db` **y** en `carta_test` (`uv run alembic -x url=$TEST_DATABASE_URL ...`).
