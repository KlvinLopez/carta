---
name: pruebas
description: Cómo se escribe una prueba en Carta con la infraestructura de tests/conftest.py (base PostgreSQL real migrada, transacción por prueba, cliente httpx sobre la app, fábricas restaurante/operador/mesa, marcador ac). Úsala antes de escribir o cambiar cualquier archivo en tests/, o cuando el usuario diga "/pruebas", "escribe la prueba de", "agrega una fixture".
---

# /pruebas — una prueba que corre igual aquí y en CI

> Lo que dejó T-0.4: la aplicación entera corre sobre la base de pruebas, cada prueba vive en una
> transacción que se revierte y todas comparten un solo bucle de eventos. Lo comprueban
> `tests/unit/test_bd_pruebas.py` y `tests/integration/test_infraestructura_pruebas.py`.

## 1. Qué te da `tests/conftest.py`

| Fixture | Qué es | Cuándo usarla |
|---|---|---|
| `sesion` | `AsyncSession` sobre la transacción de la prueba; `commit()` libera un *savepoint* y `rollback()` vuelve al último | Pruebas de servicios y consultas |
| `cliente` | `AsyncClient` de httpx sobre `app.main.app`; `get_db_session` da **una sesión nueva por petición** (`fabrica_sesion`) sobre la misma transacción | Pruebas de rutas: lo que creas con las fábricas lo ve la petición, y una petición que falla no contamina a la siguiente |
| `fabrica_sesion` | `async_sessionmaker` ligado a la conexión de la prueba (`create_savepoint`) | Cuando necesitas una segunda sesión «como otra petición» |
| `restaurante`, `operador`, `mesa` | Un restaurante, su dueño (`propietario` con `usuario`) y una mesa, coherentes con `app/db/models.py` | Casi todas las pruebas de Fase 1 en adelante |
| `fabrica_restaurante`, `fabrica_operador`, `fabrica_mesa` | Las mismas fábricas como funciones (`await fabrica_mesa(restaurante, numero=7)`) | Cuando necesitas varios o valores concretos |
| `categoria`, `platillo`, `fabrica_categoria`, `fabrica_platillo` | Una categoría y un platillo activos del `restaurante` (T-1.3); `await fabrica_platillo(restaurante, categoria, orden=3)` | Pruebas del menú. Para mirar purgas de Cloudflare, sustituye `cache_menu.purgador` por un `PurgadorCloudflare(..., cliente=httpx.AsyncClient(transport=MockTransport(...)))` y vacía la caché antes y después (fixture `cloudflare` en `tests/integration/test_admin_menu.py`) |
| `cabecera_operador` | `{"Authorization": "Bearer prueba:<uid>:google"}` del dueño de `restaurante` (T-1.2). `cliente` instala `VerificadorDePrueba` (`tests/auth_pruebas.py`); para otro usuario, `cabecera_de(usuario.firebase_uid)` | Toda petición a `/api/v1/admin`: sin ella es 401 |
| `almacen` | `AlmacenLocal` en una carpeta temporal que `cliente` instala en lugar de `obtener_almacen` (T-1.4): una subida nunca escribe en `./datos`. Mira lo subido en `almacen.raiz / "publico"` y `"privado"`; para R2, `app.dependency_overrides[obtener_almacen] = lambda: AlmacenS3(...)` contra moto (`s3_falso` en `tests/integration/test_fotos.py`) | Pruebas de fotos o de `/ready` con almacén |
| `motor_pruebas` | Motor de la sesión de pruebas (`NullPool`, `lock_timeout=5s`, `statement_timeout=30s`) | Sólo para mirar la base desde **otra** conexión (carreras, aislamiento) |
| `esquema_migrado`, `url_bd` | Base compartida migrada a `head` con la CLI de Alembic (sólo `upgrade head`) | Pruebas de esquema o que corren Alembic |
| `tests.bd_pruebas.base_desechable(url_bd, "sufijo")` | Base vacía propia del proceso, borrada al salir | Lo único que puede hacer `downgrade base` o destruir el esquema |
| `tests.dist_pruebas.construir_dist(tmp_path / "dist")` | Un `frontend/dist` mínimo (index, un asset, una fuente, manifest) | Pruebas que sirven la PWA: `monkeypatch.setattr(settings, "FRONTEND_DIST", str(dist))` y luego `create_app()` (ejemplo: `tests/integration/test_estaticos.py`) |

| `tests/invitado_pruebas.py` (T-2.1) | `entrar(cliente, codigo, token)` → `(respuesta, token)`, `estado(cliente, token, **cabeceras)`, `cambiar_alias(...)`, `con_token(token)`, `set_cookie_invitado(respuesta)`, `sin_request_id(cuerpo)` | Rutas del comensal (`/api/v1/p`). La cookie `carta_invitado` es `Secure` y el cliente va por `http://pruebas`: httpx **no** la reenvía sola, así que cada petición la manda en la cabecera `Cookie` (lo hacen los ayudantes) |
| `tests/metricas_pruebas.py` (T-4.6) | `Sala.de(sesion, restaurante, persona_id)` con `hora(dia, "23:40")` en la zona del restaurante, `mesa`, `comensal`, `comanda` (con `cancela`, cuándo se cancela cada ítem), `visita` y `vistas`; `sembrar_semana` (una semana entera con sus cuentas a mano en el docstring) | Lo que cuenta hechos pasados por día. Siembra **filas** con la hora que haga falta (los servicios fechan con la hora de la base): no sirve para probar los servicios que las escriben |

Las fábricas viven en `tests/fabricas.py` (una función `crear_<entidad>(sesion, ...)` por entidad; terminan en `commit()`, que con `create_savepoint` es un RELEASE SAVEPOINT: nada sale de la transacción de la prueba, pero lo creado sobrevive a un `rollback()` del código bajo prueba). Si una tarea necesita otra entidad (categoría, platillo, personal), **agrégala ahí** con el mismo patrón y su fixture en `conftest.py`.

## 2. Reglas

1. **Nunca crees el esquema desde los modelos ni toques `carta_db`.** La URL la decide `tests.bd_pruebas.url_de_pruebas()` (`TEST_DATABASE_URL`, o `carta_test` junto a `DATABASE_URL`); se niega si la base no se llama *test* o `ENTORNO` no es desarrollo/pruebas.
2. **No importes `app.db` ni `app.main` antes que `conftest.py`** en nada que pytest cargue antes (plugins, `conftest` de subcarpetas): el motor global nace de `settings.DATABASE_URL` al importar `app.db`, y `conftest.py` fija esa URL primero.
3. **No importes `tests.conftest` desde una prueba** salvo para constantes (`URL_PRUEBAS`, `Fabrica`); las funciones compartidas van en `tests/bd_pruebas.py` o `tests/fabricas.py`.
4. **No abras tu propio bucle ni cierres el pool** (`asyncio.run`, `close_db()`): todo corre en el bucle de sesión de pytest-asyncio (`asyncio_default_fixture_loop_scope` y `asyncio_default_test_loop_scope` en `pyproject.toml`).
5. **Lo que no debe sobrevivir, no sobrevive:** no limpies tablas a mano; si una prueba necesita que algo quede confirmado de verdad (otra conexión debe verlo), dilo en el docstring y borra lo que creaste en un `finally` (receta en §3).
6. **Un `rollback()` del código vuelve al último *savepoint*, no borra las fábricas.** Si tu servicio captura `IntegrityError` y hace `rollback()`, la prueba sigue viendo `restaurante`, `mesa`, etc. Lo verifica `test_un_rollback_del_codigo_no_borra_lo_confirmado_por_las_fabricas`.
7. **Cada petición del `cliente` tiene su sesión**, como en producción: un 409/500 en una petición y un 200 en la siguiente se prueba en la misma prueba sin trucos. Si una prueba necesita ver el estado de la sesión de una petición, usa `sesion` (misma transacción).
8. **Nunca `downgrade base` ni DDL destructivo sobre la base compartida:** varias corridas de pytest la usan a la vez. Usa `base_desechable` (ejemplo: `tests/unit/test_modelos.py::test_migracion_sube_baja_y_vuelve_a_subir`).
9. **Cada prueba de criterio lleva `@pytest.mark.ac("AC-x.y")`** (regla dura 15; en el frontend, un comentario `// @ac AC-x.y` justo encima del `it(`, `test(` o `describe(`: un `AC-x.y` en el título no cuenta, ni un marcador sobre `it.skip`); `uv run python scripts/verificar_trazabilidad.py --tarea T-x.y --estricto` lo comprueba. Nada de `skip` ni `xfail`.
10. **Variables de entorno:** una prueba que dependa de `ENTORNO` o `SECRET_KEY` los fija explícitamente (`monkeypatch` o `Settings(_env_file=None, ENTORNO=...)`); CI corre con `ENTORNO=pruebas`.
11. **El guard de Bash lee el texto de los comandos:** una prueba que mencione `create_all(`, `downgrade base` o `DROP TABLE` se escribe con Write/Edit, no con `cat <<EOF`.
12. **Cabeceras, cachés y políticas se comparan con literales** (`"public, max-age=31536000, immutable"`, la CSP de 02 §12), nunca con la constante del módulo: una constante cambiada a `max-age=60` pasaría la prueba que la importa (24 de 56 mutaciones sobrevivieron así en T-0.6).
13. **Recorrer «todas las rutas» se hace sobre `app.openapi()["paths"]`, no sobre `app.routes`:** esta versión de FastAPI registra los routers incluidos de forma perezosa (`_IncludedRouter`) y `app.routes` no trae ningún `APIRoute` de `/api/v1` (una prueba parametrizada sobre él corre cero casos). Ejemplo: `RUTAS_ADMIN` en `tests/integration/test_auth_admin.py`, con un `assert len(...) >= N` que impide que pase vacía.
14. **Ruta nueva de `/admin` por id de recurso (`/platillos/{id}`, `/mesas/{id}`…):** necesita su dependencia `*_del_operador` (como `platillo_del_operador` en `app/api/admin/dependencias.py`) y su caso en `test_un_recurso_ajeno_es_404_igual_que_uno_inexistente`; el token sólo prueba quién eres, no de qué restaurante es el recurso (AC-15.3).
15. **Timeouts:** cada prueba tiene 60 s (`pytest-timeout`) y cada sentencia de `motor_pruebas` 30 s, con 5 s de espera de candado. Si una prueba los necesita más largos, el diseño está mal (una espera de candado casi siempre es una fila sin confirmar de otra sesión).
16. **Un `{rid}` o id inventado da 404 antes de validar el cuerpo:** FastAPI resuelve `restaurante_del_operador` (y los `*_del_operador`) antes de mirar el JSON. Una prueba de 422 por cuerpo usa el `restaurante` propio, no `UUID_X` (T-1.3).
17. **Si sustituyes `httpx.AsyncClient` con `monkeypatch`, guarda antes la clase real** (`ClienteReal = httpx.AsyncClient`) y construye con ella: la lambda que llama a `httpx.AsyncClient(...)` se llama a sí misma, y un `except Exception` del código lo esconde como «purga fallida» (T-1.3).
18. **Un `max(...)`/`count(...)` después de asignar en el ORM ve el cambio** (autoflush): calcula antes de `setattr`. Lo protege `test_mover_un_platillo_de_categoria_lo_pone_al_final` (T-1.3).
19. **Nada de peticiones simultáneas con `cliente`** (`asyncio.gather(cliente.get(...), ...)`): todas las sesiones por petición viven sobre la **única** conexión de la prueba y asyncpg no admite dos operaciones a la vez (sale 503/500 de la base, no del código). Para probar concurrencia, llama al servicio directo con `gather` (ejemplos: `test_el_semaforo_nunca_deja_pasar_mas_procesos_de_los_debidos`, `test_ready_no_sondea_r2_en_cada_llamada`) o usa `motor_pruebas` con conexiones propias (§3) (T-1.4).
20. **Memoria pico en un subproceso: `VmHWM` de `/proc/self/status`, nunca `ru_maxrss`**: en Linux `ru_maxrss` sobrevive a `fork` + `exec` y el hijo hereda el pico de pytest (~500 MB). Genera el archivo en otro subproceso para que no cuente (`tests/unit/test_assets.py`, T-1.4).
21. **Un atributo ORM leído después de `rollback()` está expirado**: recargarlo es I/O implícita y en async sale `MissingGreenlet` → 500. Guarda en una variable lo que necesites (p. ej. `estado` para `detalles`) **antes** del `rollback()` y luego lanza el `ErrorCarta`. Lo protege `test_solo_se_confirma_una_importacion_lista` (T-1.9). **También en la prueba (T-3.1):** cuando el servicio hace `rollback()` ante un error esperado (403, 409, 410), las filas de las fixtures (`platillo`, `restaurante`, un ítem ya agregado) quedan expiradas en la `sesion` de la prueba y el siguiente `platillo.id` da `MissingGreenlet`; guarda los ids antes (fixture `pid` en `tests/unit/test_servicio_orden.py`) o relee con `populate_existing=True`.
22. **Código de una etiqueta vieja en otro proceso (T-3.22):** extrae `app/` con `git archive <etiqueta> app` a `tmp_path` y córrelo con `PYTHONPATH` **sustituido** (no antepuesto: el hook de sesión exporta `PYTHONPATH` con la raíz del repo y el `app` de hoy ganaría), y comprueba `app.__file__` en la salida. La etiqueta no viene en el clon de la nube ni en el checkout de la CI: la traen el hook y un paso de `ci.yml`. Ejemplo: `tests/integration/test_rollback_v010.py`.
23. **Un permiso (o cualquier guarda) se ve aunque la ruta sea de contrato (T-3.13):** FastAPI llama a las dependencias **antes** de lanzar los errores de validación de la ruta, así que con un id sin forma de UUID quien pasa la guarda recibe 422 y quien no, el 404 de la guarda; si además inviertes la fila en la base, demuestras que se lee la tabla y no el rol (`tests/integration/test_permisos_personal.py`). Una dependencia que declara el mismo `cuerpo: Modelo` que la ruta lo comparte sin cambiar el contrato.
24. **Mutaciones a mano: copia de respaldo, nunca `git checkout <archivo>`** (T-3.13): con cambios sin commit, `checkout` los borra junto con la mutación. `cp archivo $SCRATCH/x.bak`, muta, corre la prueba y `cp` de vuelta. **Mutar una migración no basta:** la base de pruebas compartida ya está en `head` y `upgrade head` no la vuelve a correr; baja antes (`uv run alembic -x url=<URL de pruebas> downgrade <anterior>`), corre la prueba, restaura el archivo y vuelve a subir (ronda de T-3.13, C4). Si no bajas, la función mutada nunca llega a la base y **todas** parecen sobrevivir (T-4.38).
25. **Las pruebas de integración suponen una base vacía (DF-27, T-4.3):** varias leen tablas enteras (`select(PersonalRestaurante.pin_hash)`) y cuentan lo que ven; sobre una base con la semilla o con una copia restaurada de un respaldo fallan 37 de 2,895 sin que nada esté roto. No las corras contra datos reales; si necesitas probar un esquema restaurado, restáuralo con `scripts/restaurar.sh --sin-datos` (esquema y la fila de `alembic_version`) y corre ahí `pytest tests/integration -q`. Los datos de un respaldo se comprueban con los conteos que imprime `restaurar.sh`, no con pytest.

## 3. Receta de carreras (dos conexiones)

Una segunda conexión **no ve** las filas de la transacción de la prueba y, si choca con una clave única sin confirmar, espera hasta `lock_timeout`. Para una carrera real (INV-3 de T-1.1: una conexión bloquea la orden sin confirmar y otra inserta un ítem) los datos base tienen que estar confirmados de verdad:

```python
async def test_carrera_inv3(motor_pruebas: AsyncEngine) -> None:
    creados: list[UUID] = []
    async with motor_pruebas.connect() as c:                      # datos confirmados de verdad
        async with c.begin():
            ... INSERT ... RETURNING id -> creados.append(...)
    try:
        async def bloquea() -> None: ...                           # conexión 1: UPDATE ... bloqueada = true, sin commit, espera un poco
        async def inserta() -> None: ...                           # conexión 2: INSERT item_orden; debe esperar y recibir IntegrityError
        resultados = await asyncio.gather(bloquea(), inserta(), return_exceptions=True)
        assert sum(isinstance(r, IntegrityError) for r in resultados) == 1
    finally:                                                       # limpieza: 0 filas después
        async with motor_pruebas.connect() as c:
            async with c.begin():
                ... DELETE ... WHERE id = ANY(:ids)
```

Cada conexión sale de `motor_pruebas.connect()` (dos conexiones asyncpg distintas); el `lock_timeout` de 5 s convierte un cuelgue en un error con diagnóstico.

**Esperar a que la otra conexión de verdad esté bloqueada (T-2.1):** para una carrera con orden fijo («A cierra la sesión, B entra y espera el candado, A confirma»), toma el `pid` de B con `SELECT pg_backend_pid()` en su `AsyncSession` (la sesión retiene la conexión mientras dura la transacción), lanza B con `asyncio.create_task` y consulta desde una tercera conexión `pg_stat_activity.wait_event_type = 'Lock'` para ese `pid` antes de que A confirme (`_esperar_bloqueo` en `tests/integration/test_entrar.py`). Sin eso la prueba puede pasar sin que B haya llegado a esperar. Muta la condición o el tipo de candado y comprueba que la prueba falla.

**Orden fijo entre dos llamadas al servicio real (T-3.8):** cuando el servicio confirma solo (no puedes dejar su transacción abierta), una **tercera** conexión toma `SELECT … FOR UPDATE` de la sesión, lanzas la operación A y esperas a que espere el candado (`pg_stat_activity`), luego la B y lo mismo, y sueltas: la cola de PostgreSQL las atiende en ese orden (`_en_orden` en `tests/integration/test_ciclo_concurrencia.py`). Así se prueban las dos órdenes de una carrera sin `sleep`. **Marcas del ciclo en una prueba con `sesion`:** todas llevan la misma hora (la de la transacción de la prueba); compara conjuntos o usa `ciclo.historial`, que desempata por el orden de `PASOS_CICLO`, y prueba las medidas con `ciclo.tiempos` sobre horas dadas.

**Avisos de `NOTIFY` (T-3.0):** se entregan sólo al confirmar, así que la prueba usa conexiones `asyncpg` propias (`asyncpg.connect(url_bd sin "+asyncpg")`): una con `add_listener` y otra que escribe y confirma; para recibir, la oyente da vueltas de `SELECT 1` (`Oyente.esperar` en `tests/integration/test_disparador_avisos.py`). Para limpiar una orden **confirmada** (no se borra, INV-3) primero `UPDATE orden_personal SET estado = 'armando', bloqueada = false`.

**Contrato que crece (T-3.0):** `openapi-typescript` vuelve **obligatorio** en TypeScript todo campo con `default` publicado; un campo nuevo con valor por defecto en una respuesta que ya existe rompe los datos simulados del frontend (`tsc`). Quítale el `default` del esquema (`json_schema_extra` que haga `pop("default")`, como `SesionEstado.entrada_cerrada`) o publícalo como `X | None = None`. Y si el simulador de un carril compara llaves con el esquema (`admin-ajustes-servicio.test.ts`), el campo nuevo lo añade la tarea dueña de ese carril. Antes de `sincronizar` en una sesión nueva, `npm --prefix frontend ci` (sin `node_modules` falla con `MODULE_NOT_FOUND`).

**Datos confirmados y tareas de fondo reales:** el *lifespan* de la app arranca el trabajo periódico de sesiones (`TrabajoPeriodico`, T-3.18; antes `CierreInactivas`) sobre la base de pruebas; si otra corrida lo arranca a la vez puede cerrar sesiones vencidas que tu prueba confirmó. Asevera el estado final (todas `cerrada`, ninguna dos veces), no quién cerró cada una. Una prueba del *lifespan* sustituye `correr` de **cada** tarea de fondo (`Procesador` y `TrabajoPeriodico`).

**SQL directo con un mismo parámetro en dos papeles (T-3.1):** `SET estado = :e, bloqueada = (:e <> 'armando')` da `AmbiguousParameterError` en asyncpg (VARCHAR frente a TEXT) aun con `CAST`; calcula el segundo valor en Python y pásalo como otro parámetro (`poner_orden` en `tests/orden_pruebas.py`). **Mutaciones a mano:** guarda una copia del archivo antes de mutarlo; `git checkout` no restaura un archivo nuevo sin commit. **Probar `populate_existing`:** carga la fila en la misma transacción **guardando la referencia** (el mapa de identidad es débil: un `await sesion.get(...)` descartado no deja nada), cámbiala con SQL sin `commit` y llama al servicio (`test_una_segunda_operacion_ve_el_cambio_hecho_por_fuera`); un `SELECT … FOR UPDATE` del ORM ya relee la fila. **Nunca detengas una corrida de pytest a medias** (`TaskStop`, Ctrl-C) ni hagas `git stash` mientras corre: las fixtures con datos confirmados no limpian y otras pruebas que cuentan filas fallan después (en T-3.1, dos `carrera-orden-*` rompieron `test_mesas.py`); si pasa, borra esos restos con el procedimiento del `finally` de la fixture.

**Limpieza de datos confirmados siempre en el `finally` de la fixture (T-3.2):** un `DELETE` al final del cuerpo de la prueba no corre si la prueba falla (una mutación dejó una fila de `clave_idempotencia` en `carta_test` y rompió tres pruebas después); lo que no cuelga del restaurante (claves de idempotencia) se borra por sus miembros en la misma limpieza. Para borrar órdenes `enviada` o `confirmada`, una por una: desbloquear todas a la vez deja dos `armando` del mismo miembro y choca con `uq_orden_viva_por_miembro` (`mesa_confirmada` y `borrar_restaurante` en `tests/comanda_pruebas.py`). httpx no manda cabeceras con caracteres no ASCII (`UnicodeEncodeError` antes de la petición): una `Idempotency-Key` larga de prueba va en ASCII.

## 3a. Caché del sondeo del comensal (T-2.1)

`app.services.sesion.cache_estados` guarda en memoria del proceso el estado de cada sesión 2 s y sólo lo invalidan las escrituras del servicio. Una prueba que cambia la sesión, sus miembros o sus órdenes **directamente en la base** llama a `servicio.cache_estados.invalidar(sesion_id)` después del `commit()` (o la fixture `autouse` que hace `vaciar()`); si no, el siguiente `GET /p/sesion` sale de la memoria y la prueba ve el estado viejo.

**Con la escucha de avisos (T-3.20)** la memoria vive 60 s y la invalida el `NOTIFY` de la base. Sin `lifespan` (el `cliente` de siempre) no hay escucha: la memoria sigue en 2 s y todo lo de arriba vale. Una prueba que **arranca** una escucha (`tests/avisos_pruebas.escucha_en_proceso`) la deja al salir con `vida = 2` y `vaciar()`; si la tuya cambia `cache_estados.vida` a mano, devuélvela igual. `vaciar()` ya no borra las generaciones a cero: sube un piso que invalida toda lectura en curso. **Entre una escritura y mirar lo guardado, espera a que la escucha esté al día** (`_al_dia` en `test_avisos.py`: un `NOTIFY` centinela; llegan en orden): el aviso de la escritura, atendido a mitad de la lectura siguiente, impide guardar su foto y la prueba falla sólo a veces. Para comprobarlo, retrasa `Escucha._al_recibir` unos milisegundos con un complemento de pytest (T-4.6).

**Líneas de avisos y datos confirmados (T-3.20).** Un `NOTIFY` sólo sale al confirmar, así que las pruebas del canal no usan `cliente` (su transacción nunca confirma): `tests/avisos_pruebas.py` trae `MesaConfirmada` (crea y borra un restaurante con mesas con la sesión de la aplicación), `cliente_confirmado()` (la aplicación **sin** sustituir `get_db_session`; no se combina con `cliente`) y `LineaCruda` (abre `GET /p/sesion/eventos` llamando a la aplicación ASGI a mano: httpx sobre `ASGITransport` junta el cuerpo entero y una línea nunca termina). Para lo que cruza procesos, `tests/integration/test_avisos_dos_workers.py` levanta uvicorn con dos workers y `ENTORNO=pruebas`, que añade `X-Carta-Worker: <pid>` a cada respuesta. Los plazos de la línea se acortan con `monkeypatch.setattr(settings, "LINEA_LATIDO_S", 1.0)` (cotas: latido ≥ 1 s, vida ≥ 5 s); si la prueba dura más que la vida (5 s ± 20 %), alárgala o la línea se cierra a media prueba. **Una corrida interrumpida a mano** (Ctrl-C, `TaskStop`) se salta la limpieza y deja un restaurante confirmado en `carta_test` que rompe las pruebas que cuentan filas globales (`test_mesas.py`); bórralo con el `DELETE` de `MesaConfirmada.borrar`. `MesaConfirmada.borrar` también borra las claves de idempotencia de sus miembros (T-4.4: una prueba que confirmaba con `Idempotency-Key` sobre `MesaConfirmada` dejó tres en `carta_test` y rompió seis de `test_idempotencia.py`, que cuenta todas las de `orden_confirmar`); **una tabla nueva que no cuelgue del restaurante entra en esa limpieza en el mismo PR**.

**La CI corre con `ENTORNO=pruebas` y tu terminal no (T-3.20).** Lo que `create_app` monta sólo en pruebas (el middleware `X-Carta-Worker`) cambió el orden de middlewares y rompió `test_cabeceras.py` sólo en la CI. Antes del push, la suite entera con `ENTORNO=pruebas uv run pytest -q`. **Dos workers reales:** con `--workers 2` el sistema reparte las conexiones sin garantía (en la CI llegaban todas al mismo worker, también en lotes concurrentes, y los reintentos acabaron en el 429 del límite por comensal). Para una prueba que necesita un worker concreto, levanta **dos procesos de uvicorn de un worker cada uno en dos puertos** (`workers` en `test_avisos_dos_workers.py`): son dos workers de verdad y la prueba elige a cuál va cada petición.

**`rollback()` de un servicio con la `sesion` de la prueba (T-3.10):** la `sesion` y las peticiones del `cliente` comparten conexión con *savepoints*; si la `sesion` abrió su transacción **antes** de una petición HTTP y después llamas a un servicio que hace `rollback()` (un 409 esperado), deshace también lo que confirmó esa petición. Haz `await sesion.commit()` justo antes de llamar al servicio (`test_hallazgo_4_aprobar_no_deja_a_luis_en_dos_mesas`).

**Campo nuevo en la foto de la mesa (T-3.10):** `test_un_aviso_que_no_cambia_la_version_no_manda_cambio` escribe una columna de `sesion_grupal` que avisa pero **no** sale en la foto (hoy `fin`); quien publique en `leer_estado` la columna que usa esa prueba la rompe: cámbiala por otra que siga fuera de la foto. **`marca_ciclo.ocurrido_en` lo fija la base** (`now()`, hora de inicio de la transacción): no lo compares por igualdad con una hora de Python ni con la `ahora=` inyectada. **`now()` no avanza en toda una prueba** (el `cliente` y las fábricas comparten la transacción de la prueba): un vencimiento que compara con `now()` (un código que se vence con `creado_en + 1 µs`, un «hace 5 min») nunca pasa en la prueba; el servicio usa `clock_timestamp()` (T-3.27, `aparatos.py`) y la prueba mueve la columna hacia atrás con `now() - interval` como reloj simulado.

**`/op` desde T-3.27:** toda petición a `/op` lleva la cookie de un aparato autorizado que pone el helper (`tests/aparato_pruebas.py`: `cabecera_de`, el gancho del `cliente` y de `cliente_confirmado`, `LineaCruda(aparato=...)`). Una petición sin forma de saber su restaurante (sin cookie de la persona ni `slug`) usa `cabecera_aparato(sesion, rid)`; para probar un aparato **sin** autorizar, la cabecera `SIN_APARATO` o una cookie `carta_aparato` propia. **Desde T-4.15 (AC-41.13) la cookie de la persona sólo vale con el aparato con el que se emitió** (`apa` del token): `token_de` emite con el aparato de prueba del restaurante (el que pone el gancho); si la prueba usa un aparato propio (`autorizar`, `_autorizar_por_codigo`), pásale `aparato_id=` (`aparato_del_valor(cookie)` para un valor de cookie) y créalo **antes** del token. Síntoma de olvidarlo: 401 `SESION_REVOCADA` donde se esperaba 200.

**Personal (T-3.4).** La cookie sin pasar por el PIN: `tests/personal_pruebas.cabecera_de(sesion, persona)` (hora de emisión de la base, posterior al `sesiones_desde` de la fábrica). La línea del personal: `LineaCruda(token, ruta="/api/v1/op/eventos", cookie=COOKIE_PERSONAL)`. Una llamada sin el enfriamiento de un minuto: `fabricas.crear_llamada(sesion, sesion_id)`. Los límites de `/op` (`app.api.operacion.limites`) los vacía `limites_en_cero`; para probar un tope sin N peticiones, llena la ventana a mano (`entrar_por_ip.intentar(ip)`, `fallos_por_restaurante.reservar(rid)`). Un espía sobre `personal.verificar_pin` (con `monkeypatch`) dice si se gastó el hash. **Teardown con datos confirmados:** si un mismo comensal tiene dos rondas enviadas, `MesaConfirmada.borrar` choca con `uq_orden_viva_por_miembro` y deja el restaurante en `carta_test` (decenas de pruebas que cuentan filas fallan después); borra con `comanda_pruebas.borrar_restaurante(async_session, rid)`, que va orden por orden. Una espera negativa («no terminó porque espera el candado») se comprueba con `personal_pruebas.alguien_espera_un_candado()` (`pg_locks`, sólo de su base), no con `sleep`.

**La memoria del piso desde T-4.4** (`avisos.memoria_piso`: la foto de `GET /op/mesas`, la de la línea del personal y las comandas pendientes de `GET /op/comandas`): la fixture autouse `memoria_del_piso_sin_vida` de `tests/conftest.py` la deja **sin vida** en toda prueba, así que una prueba que cambia la base directo (fábricas, servicios, SQL) y después lee el piso ve lo de la base, como antes. La prueba que ejercita la memoria le da vida (`con_memoria` en `tests/integration/test_ajustes_de_carga.py`) y cuenta las fotos leídas sustituyendo `comanda.leer_foto`. **Una escucha en proceso (`escucha_en_proceso`) le da 60 s al conectar** (`_al_recuperar`): si la prueba mueve el reloj a mano (p. ej. `ultimo_uso_en` hacia atrás para vencer un aparato), adelanta también `avisos.memoria_piso.reloj` (`test_el_vencimiento_corta_la_linea_en_el_siguiente_latido`). **Un plazo de candado en una prueba** (`orden.PLAZO_CANDADO_COMENSAL_MS`) se acorta con `monkeypatch` y el candado lo retiene una tercera conexión `asyncpg` con `SELECT … FOR UPDATE` sin confirmar (`_retener_la_sesion`).

**La llave de la mesa desde T-4.22 (Spec 004):** escanear ya no une a nadie. El gancho del `cliente` y de `cliente_confirmado` (`tests/llave_pruebas.poner_llave`) mete en cada `POST /p/sesion/entrar` con `codigo_mesa` y sin `llave` ni `cifras` el secreto de una llave del **dueño de pruebas** (un operador propietario que crea `LlavesDePrueba.dueno`, fuera del personal y de sus topes); en servicio, `entrar_con_llave(sesion, codigo, ...)` en lugar de `entrada.entrar`. Para probar el escaneo **sin** llave, la cabecera `SIN_LLAVE` (`escanear(..., sin_llave=True)`). Con la base confirmada, `llave_confirmada(codigo)`; `borrar_duenos_creados` (fixture autouse) borra los usuarios que dejó. Desde T-4.26 no hay solicitudes de entrada ni avisos de la mesa por limpiar: una fila de antes que la prueba necesite (la purga de 24 h, o comprobar que el piso, el detalle y la versión ya no la ven) se escribe con `fabricas.crear_solicitud` o `fabricas.crear_llamada(..., motivo="mesa_por_limpiar")`, nunca con `entrar`. Síntoma de olvidarlo: 409 `LLAVE_NECESARIA`; usuarios de más en `test_auth_admin`: un dueño de pruebas que nadie borró.

## 3a'. Caché del menú público (T-2.2)

`app.services.cache_menu.cache_menu` (30 s por `slug`, singleton) alimenta `GET /p/menu/{slug}`. Una prueba del menú necesita una fixture `autouse` que haga `cache_menu.vaciar()` y sustituya `cache_menu.reloj` por un reloj a mano (`Reloj` en `tests/integration/test_menu.py`): la edad de la copia decide `max-age`/`s-maxage` y los 30 s de vigencia. «Otro worker» = cambiar la base **sin** `cache_menu.invalidar` (el `PATCH` real sí invalida, y sólo la memoria de su worker). Para una escritura a mitad de una lectura, envuelve `menu_publico._armar` y haz `commit()` sobre la sesión que recibe (no sobre `sesion`: comparten conexión y chocan los *savepoints*).

## 3a''. Límites de tasa del comensal (T-2.3)

`app.api.publico.limites` cuenta en memoria del proceso (120/min por miembro, 600/min por IP sin cookie). `cliente` llama a `limites.vaciar()` al empezar y al terminar; una prueba que hace cientos de peticiones o mide la ventana sustituye `reloj` de **cada** limitador (`por_token`, `por_ip`, `eventos_por_token`) por un reloj a mano (fixture `reloj` en `tests/integration/test_rate_limit.py`) y avanza 0.25 s o 3 s (valores exactos en binario: con 0.45 un `Retry-After` esperado de 6 sale 7). Para un límite chico, `monkeypatch.setattr(limites, "por_ip", limites.VentanaMovil(5, reloj=reloj))`. La IP la decide `limites.ip_de_peticion` (T-2.8): en pruebas `SECRETO_DEL_BORDE` va vacío y la IP es el par de la conexión (siempre la misma con el cliente ASGI; `X-Forwarded-For` no cuenta). Para IP distintas, `tests.borde.activar(monkeypatch)` y las cabeceras `tests.borde.via_borde(ip)`, lo que pondría Cloudflare.

**Analítica después de la respuesta:** una escritura «que nunca debe tumbar la ruta» (analítica, `rollback()` en su `except`) va **después** de leer todo lo que la respuesta necesita de las filas ORM; si no, al fallar expira lo cargado y la ruta da 500 `MissingGreenlet` (regla 21). Pruébalo con un error real de la base (un valor que no cabe en la columna), no sólo con una excepción de Python: `test_si_la_base_rechaza_el_scan_entrar_responde_200_y_el_miembro_queda`.

## 3a'''. Límites de `/admin`, aislamiento y `Settings` de staging (T-4.1)

- `app.api.admin.limites` (por IP, escrituras por operador, PIN) también se vacía en la fixture autouse de `conftest`; un límite chico se prueba igual: `monkeypatch.setattr(limites_admin, "escrituras_por_operador", VentanaMovil(2))`. Una prueba que crea más de `MAX_RESTAURANTES_POR_CUENTA` restaurantes con la **misma** cuenta sube el tope con `monkeypatch.setattr(settings, ...)`.
- Aislamiento: no fijes el código del 404 (los hay de dominio, `SESION_NO_ENCONTRADA`): compara la respuesta con ids de otro restaurante contra la de ids inexistentes y exige 404 (`tests/integration/test_aislamiento.py`). Una ruta nueva entra sola; si no tiene id, va a `SIN_ID` con su motivo.
- `Settings(ENTORNO="staging", ...)` en una prueba: `SECRET_KEY=secrets.token_urlsafe(32)`, nunca `"x" * 40` (pide 32 caracteres y 10 distintos, y ninguna cadena con forma de llave entra al repositorio).
- Antes de escribir un archivo de pruebas que el brief manda «ampliar», `ls` primero: `Write` sobre uno que existe lo sustituye entero.

## 3b. Rutas crudas (`..`, `%ZZ`, `%2F`)

httpx normaliza la URL antes de enviarla (`/assets/../x` llega como `/x`, `/..` como `/`), así que un *path traversal* o un escape inválido no se pueden probar con `cliente.get(...)`. Llama a la aplicación con un `scope` ASGI escrito a mano (`_llamar_crudo` en `tests/integration/test_estaticos.py`): `asgi.spec_version = "2.4"` y un `receive` que devuelva `http.request` y después `http.disconnect`, o `FileResponse` se queda esperando la desconexión hasta el `timeout`.

## 3b'. Subidas: «no se leyó el cuerpo» y `Content-Length` mentiroso (T-1.4)

httpx siempre manda el `Content-Length` real. Para probar un 413/401/404 **sin leer el cuerpo** o un `Content-Length` que miente, llama a `app` con un `scope` a mano y un `receive` que cuente cuántos trozos le pidieron (`Cuerpo` y `_crudo` en `tests/integration/test_fotos.py`); con el fixture `cliente` activo, las sustituciones de base, token y almacén ya están puestas. Imágenes de prueba generadas al vuelo en `tests/imagenes_pruebas.py` (JPEG con EXIF, PNG, HEIC con `pillow-heif`, PDF, bomba de píxeles, AVIF disfrazado); nada binario en el repo.

**Cuerpos JSON grandes (T-1.9, A2):** FastAPI lee y valida el cuerpo JSON **antes** de cualquier dependencia, así que una dependencia de `Content-Length` llega tarde; para acotar un `POST` JSON usa la clase de ruta `subidas.ruta_con_tope(maximo, plazo)` (corta por cabecera sin leer y el *chunked* al pasar el tope, sin el margen de 64 KB del multipart) y pruébalo con `_crudo` + `Cuerpo` (`pedidos == 0`). Una lista que se valida hijo por hijo se acota con un `model_validator(mode="before")` que cuente primero.

**Tareas asyncio en pruebas (T-1.9):** una tarea cancelada antes de su primer `await` **nunca ejecuta su cuerpo**: espera un `Event` que la tarea pone al arrancar antes de cancelarla, o la prueba se cuelga hasta el *timeout* de 60 s. Si un bucle espera un intervalo (10 s), despiértalo desde dentro del primer ciclo en lugar de esperarlo.

## 3b''. R2 sin red

S3 falso = `moto.server.ThreadedMotoServer(ip_address="127.0.0.1", port=0)` (dependencia de desarrollo). Crea los buckets con un cliente `region_name="us-east-1"`: moto rechaza `CreateBucket` con la región `auto` que usa la aplicación (para R2), aunque acepta `auto` en `PutObject`/`HeadBucket`. Un `Settings(ENTORNO="staging"|"produccion")` válido exige las seis `R2_*` desde T-1.4: pásalas (`R2_COMPLETO` en `tests/unit/test_config.py`) o, si la prueba no es de configuración, `Settings.model_construct(...)`.

## 3c. API de Claude sin llave (importación, T-1.8)

- Cliente falso = **SDK real** sobre `httpx2.MockTransport`: `anthropic.AsyncAnthropic(api_key="sk-ant-prueba", max_retries=0, http_client=anthropic.DefaultAsyncHttpxClient(transport=httpx2.MockTransport(manejador)))`. Así se prueban el cuerpo enviado y el mapeo 429/400/5xx → excepciones del SDK; no simules `messages.create` a mano. Usa `httpx2` (el SDK 1.x+ lo exige), nunca `httpx`.
- El manejador responde en orden una lista de `httpx2.Response` o excepciones (`httpx2.ConnectError` = red caída) y guarda `json.loads(peticion.content)`. Respuestas en `tests/fixtures/menus/*.respuesta.json`; clase `ApiFalsa` en `tests/unit/test_importacion.py`.
- Las pausas de reintento se inyectan (`dormir=`): ninguna prueba duerme.
- **Procesador en segundo plano (T-1.9):** nunca se arranca solo en pruebas (httpx no corre el *lifespan*). Construye `Procesador(fabrica_sesion, almacen, cliente=api.cliente, extraer=functools.partial(extraer_menu_detallado, dormir=api.dormir, reloj=api.reloj))` y llama a `ciclo()`/`procesar_una()`/`tomar()` a mano. Concurrencia con `asyncio.Event` (dos extractores que se esperan), nunca `sleep`; «sin conexión durante la llamada» se prueba con una fábrica que cuenta sesiones abiertas (`FabricaQueCuenta`); el *lifespan* con `app.router.lifespan_context(app)` y `Procesador.correr` sustituido. Ejemplos en `tests/integration/test_importaciones.py`. Lo que cuesta dinero va en `tests/live/` con `@pytest.mark.live` (excluido por `addopts`, se corre con `-m live`).

## 4. Esqueleto

```python
"""T-x.y: <qué protege>."""

import pytest
from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import Mesa, Restaurante


@pytest.mark.ac("AC-x.y")
async def test_<criterio>(cliente: AsyncClient, sesion: AsyncSession, restaurante: Restaurante, mesa: Mesa) -> None:
    respuesta = await cliente.get(f"/api/v1/p/mesas/{mesa.codigo_publico}")
    assert respuesta.status_code == 200
```

## 5. Verificar

```bash
uv run pytest -q                                     # todo en verde, local
ENTORNO=pruebas uv run pytest -q                     # como en CI
env -u TEST_DATABASE_URL uv run pytest -q            # sin variables: deriva carta_test
uv run python scripts/verificar_trazabilidad.py --tarea T-x.y --estricto
(uv run pytest -q & uv run pytest -q & wait)              # dos corridas a la vez (ver nota)
# Nota (T-2.1): la suite NO es del todo reentrante. Las fábricas ya llevan `SUFIJO_PROCESO`
# en `slug` y `firebase_uid` (antes las dos corridas creaban `restaurante-1` a la vez y una
# esperaba el candado UNIQUE de la otra), pero `test_seed.py` (siempre `la-ceiba`) y las
# carreras de `test_importaciones.py` (cola compartida confirmada de verdad) chocan entre dos
# corridas simultáneas **sobre la misma base** con `lock timeout`. Si fallan sólo con dos
# corridas, repítelas solas; para ir más rápido está el guion de abajo, con una base por grupo.
```

**La puerta en grupos a la vez, cada uno en su base** (T-4.35): es como corre la CI y como se corre la suite entera en local.

```bash
uv run python scripts/pruebas_en_grupos.py               # la suite entera
uv run python scripts/pruebas_en_grupos.py --cobertura   # como la CI
uv run python scripts/pruebas_en_grupos.py tests/unit    # acotada a archivos o carpetas
```

Lanzada con `&` desde `sh` (o `nohup sh -c '…' &`), la suite hereda SIGINT ignorado y las dos pruebas `[atiende_sigint]` de `test_pruebas_en_grupos.py` fallan sin que nada esté roto: compruébalas en primer plano (T-4.6).

- Pone `ENTORNO=pruebas`, crea **una base nueva por grupo** junto a `carta_test` (no borra ninguna) y deja las salidas en la carpeta temporal que imprime (`--carpeta` la fija). Sale con 0 sólo si todo pasó **y** lo que corrieron los grupos es lo que pytest recogió; el resumen de fallos va al final.
- **Un archivo nuevo entra solo.** El reparto sale de `scripts/tiempos_de_pruebas.json` (sin dato, el tamaño): sólo afecta al equilibrio; se regenera con `--guardar-tiempos` cuando un grupo tarda mucho más que los otros.
- **La suma se cuadra por id:** un `parametrize` con valores al azar o con la hora (un token, un `uuid4()`) necesita `ids=` fijos; sin ellos el paso sale en rojo y lo dice.
- **Los otros grupos usan el mismo servidor de PostgreSQL:** una prueba que mire `pg_locks` o `pg_stat_activity` filtra por `datname = current_database()` o por `pid` (la columna `database` de `pg_locks` viene vacía en las esperas de `transactionid`: une por `pid`).
- **Lo que no aguanta compañía corre solo y al final:** `EN_SOLITARIO`, cada archivo con su motivo (hoy `test_avisos_dos_workers.py`: arranca uvicorn con un plazo de 30 s). Un archivo que falle sólo acompañado entra ahí; nunca se le afloja el plazo ni se salta.
- **Cada grupo tiene un plazo** (15 min; el solitario, 4; con menos grupos crece en proporción): el que lo pasa se detiene, su salida se imprime entera con la última prueba anotada y el paso sale en rojo. En una máquina lenta, `--plazo <segundos>`.
- Un archivo suelto o una mutación se siguen corriendo con `uv run pytest <archivo>`.
- **La cobertura necesita `concurrency = ["thread", "greenlet"]`** (`pyproject.toml`, T-4.35): sin eso coverage pierde al azar líneas que corren después de un `await` de SQLAlchemy (`correcciones.py` salía en 35 % y estaba en 99 %). Un `COVERAGE_RCFILE` propio trae esa línea.
- **El PostgreSQL local confía en `127.0.0.1`:** una contraseña mala conecta igual. Para probar un fallo de base usa un puerto cerrado o un rol que no exista.

**Analítica: un `dish_view` cuenta una vez por minuto por miembro y platillo** (`analitica.vistas_recientes`, ronda 1 de T-4.28). `limites_en_cero` la vacía antes y después de cada prueba; una prueba que manda el mismo platillo más de una vez y no prueba la ventana usa la fixture `vistas_espaciadas` (cada consulta adelanta el reloj de la ventana más de un minuto), y una que la prueba fija su reloj (`reloj_vistas` en `tests/integration/test_analitica.py`).

- **`@pytest.mark.ac` va justo encima del `def`**, debajo de un `parametrize`: el verificador busca el `def` en las 40 líneas siguientes (`LINEAS_HASTA_DEF`) y una lista más larga de casos lo deja como `archivo::?` (T-4.28).
- **Frontend: los tipos los revisa `npm --prefix frontend run build`** (`tsc -b`, también los `*.test.ts` y los mocks); `npx tsc --noEmit -p frontend` no los revisa y da 0 con una prueba mal tipada (T-3.11 y otra vez T-4.28). Las pruebas se corren con `npm --prefix frontend test`: desde la raíz con `--root` fallan las que leen archivos por ruta relativa.

El CI (`.github/workflows/ci.yml`) corre lo mismo sobre PostgreSQL 16 en cada push a `master`, `agente/**` y `claude/**` y en cada PR.

## Probar un PDF con QR (T-1.5)

No hay rasterizador en el entorno: el QR se extrae como imagen incrustada (`PdfReader(...).pages[i].images`) y se decodifica con `zxingcpp.read_barcodes(imagen.image)`; se compara la URL **exacta**. Para buscar texto que no debe estar en el PDF, `qr_pdf.generar_pdf(..., comprimir=False)` deja los flujos legibles (comprimidos, un `not in` no prueba nada). Todo lo que descarga la red (`qr_pdf.descargar_logo`) se prueba con un `httpx.AsyncBaseTransport` falso; la fixture `sin_red` de `test_qr_pdf.py` anula la resolución DNS.

**Nunca parchees `socket.getaddrinfo` ni `socket.socket` globalmente** (T-1.5, segunda ronda): `loop.getaddrinfo` lo usa también asyncpg al conectar a la base por nombre, y en la CI `TEST_DATABASE_URL` lleva `localhost`; el parche mandó la conexión a una IP pública y 13 fixtures murieron por `pytest-timeout`. En local no se nota porque la URL lleva `127.0.0.1` y asyncio no resuelve una IP literal. Deja en el módulo un punto de inyección propio (`qr_pdf.resolver_host`) y sustitúyelo con `monkeypatch.setattr(modulo, …)`. Cuando una prueba toque DNS o sockets, corre la suite una vez con `localhost` en la URL: `TEST_DATABASE_URL=postgresql+asyncpg://carta:carta_dev_password@localhost:5432/carta_test uv run pytest -q --timeout 60`.

## Probar un script de `scripts/`

`scripts/__init__.py` existe (T-1.7): impórtalo como `from scripts import seed` y llama a sus funciones `async` con la fixture `sesion` y el `almacen` temporal; el `main()` de un script con guarda de entorno se prueba con `monkeypatch.setattr(settings, "ENTORNO", ...)`, nunca por subproceso (con `staging` o `produccion` `Settings` ni siquiera carga sin R2). `uv run mypy` (sin `app`) revisa también `scripts/`.
La CI corre con `ENTORNO=pruebas` y la sesión de agente con `desarrollo`: una prueba que dependa del entorno (p. ej. `seed.main()`) lo fija con `monkeypatch.setattr(settings, "ENTORNO", ...)`; si no, pasa local y falla en la CI. Compruébalo con `ENTORNO=pruebas uv run pytest <archivo>`.

## Restaurar, volver a producción y guías que alguien sigue con prisa (T-4.37)

- `scripts/probar_restauracion.sh` (con `--sin-pytest`, un minuto) prueba la ida y vuelta y la **vuelta a producción**: respaldo con el código de una migración anterior, un día de trabajo encima, restauración al lado, `predespliegue.py`, la API arriba y las cookies de antes ([`scripts/dia_perdido.py`](../../../scripts/dia_perdido.py): una comprobación por fila de `deploy/README.md` §8.8 y §8.9). Córrelo si cambias `restaurar.sh`, `respaldar.sh`, `predespliegue.py`, una cookie, el aparato o lo que ve quien vuelve.
- **Un servidor lanzado desde un guion de shell se lanza con `exec`.** `funcion &` guarda en `$!` el bash que la envuelve: al matarlo, la API anterior seguía viva en el puerto y **la prueba pasaba contra la base equivocada**. Antes de encender otro, comprueba que en el puerto ya no contesta nadie.
- **Una guía que cita pantallas, mensajes o pasos se ata por prueba** (`tests/unit/test_guia_recuperacion.py`): cada texto entre «» existe en el código y cada «8.x, paso n» existe en la guía. Si cambias un texto que cita, la prueba te manda a corregirla.
- **Una guía de emergencia se da a leer en frío, con un caso concreto** (hora, computadora, qué falla) y la pregunta «¿llegas al final?». Las dos primeras lecturas dijeron que no en dos de tres recorridos: una frase ambigua mandaba restaurar la copia que ya traía el daño, y faltaba instalar Git. Después de corregir, que la lea otra persona, no la misma.

## Scripts de navegador real (Playwright) — trampas de T-2.7

- **No abras una segunda sesión CDP (`context.newCDPSession`) en una página que vas a poner sin red con `context.setOffline(true)`**: `navigator.onLine` sigue en `true` y el evento `online` no llega. Para la caché HTTP, espera a que caduque el `max-age` (el menú trae 30 s) en vez de vaciarla por CDP.
- **Sin `clients.claim` la primera página no la controla el service worker**: recarga una vez con red antes de probar la copia sin conexión.
- **El código de mesa, las cifras, el secreto de la llave y las cookies son credenciales**: todo lo que se imprime pasa por `decir`/`limpio` de `frontend/scripts/comun.mjs`, y todo valor nuevo se registra con `secreto(valor, etiqueta)`.
- **Un menú que cambia por escritura directa a la base** no invalida la caché en proceso del API (30 s): espera ese plazo real antes de adelantar el reloj de la página (`page.clock.runFor`).
- **Pantallas que se enteran de cambios (Fase 3):** usan `iniciarCanal` de `frontend/src/compartido/eventos/canal.ts` con su ruta, su lectura con ETag y su intervalo degradado; ninguna programa un sondeo propio. En vitest, la línea es `crearServidorDeLineas` de `src/mocks/lineaSimulada.ts` (`avisar`, `latir`, `terminar`, `cortar`, `cambiarModo`); el simulador de entrada la deja por omisión en `no_existe` (404, modo degradado) y una prueba del canal pide `linea: { modo: 'normal' }`. Ninguna lectura «reciente» sustituye la lectura antes de recrear una línea que ya dijo `hola` (su cierre puede ser la mesa cerrada; lo vigila `canal.test.ts`, «un 410 en la lectura detiene la línea sin bucle»). En Chromium real: `frontend/scripts/verificar-eventos.mjs` (ver «Los guiones de `frontend/scripts/`»). Dos lecciones de la revisión de T-3.21: un ETag se compara siempre sin el prefijo `W/` (`mismaVersion`; el borde lo debilita al comprimir), y todo evento de vuelta (visibilidad, `pageshow`, `resume`, `online`) pasa por una guarda de tiempo: una ráfaga no puede multiplicar peticiones. Un guion que llama a `psql` con `execFileSync` envuelve el error con un mensaje fijo: el error trae la línea de comando con la contraseña.

## Los guiones de `frontend/scripts/` (T-4.34)

`node frontend/scripts/verificar-{eventos,pwa,personal,camara}.mjs`, `medir-ac-01-1.mjs frio lento`, `posicion-comensal.mjs` y `capturas-*.mjs`. Los cuatro `verificar-*` corren en la CI (trabajo «Guiones de Chromium», con `verificar-todo.mjs`, que también vale en local); los demás no. **Córrelos cuando cambies la entrada, la línea, el service worker, las cabeceras o la pantalla del personal** (T-4.24 rompió dos y nadie lo vio en tres días).

**Lo que piden los que levantan servidor** (se comprueba antes de crear nada y el mensaje dice cuál falta; sólo Linux o WSL): `playwright` localizable desde Node, `psql`, `DATABASE_URL_SYNC` con un PostgreSQL de esta máquina (sin parámetros tras `?`) y el build (`npm --prefix frontend run build`).

- **`comun.mjs` es el único sitio** que prepara el servidor (`prepararServidor`: base nueva en `localhost`, semilla, copia del `dist` y uvicorn con dos workers; `detener()` en el `finally`), elige el navegador (`MOTOR`, por `abrirNavegador`/`abrirPerfil`/`dispositivo`) y une a alguien a una mesa como una persona: `PersonalDeGuion` (aparato, PIN, «Dar entrada»), `unirseEnPantalla`/`irALaMesa` para una página y `ComensalHttp.sentar` sin navegador. Un cambio de la entrada se corrige ahí; ningún guion escribe la llave en la base.
- `servidor_de_guiones.py` es la app real con el verificador del dueño sustituido (un token al azar por corrida); sólo arranca en `desarrollo` y contra una base local, y se apaga solo si muere el guion (`kill -9` incluido).
- **Nada de fuera llega a la app de los guiones:** las variables de fotos, correo, Sentry, Cloudflare, la API de Claude y el borde van **vacías**, no borradas (`entornoDelServidor`): `Settings` lee el `.env` de la raíz para lo que no esté en el entorno. Una variable nueva de ese tipo entra en `EN_BLANCO`.
- **En la CI** un guion nuevo de comprobación entra en `GUIONES` de `verificar-todo.mjs`, que recoge el código de salida de cada uno y no enseña ni sube un registro con códigos de mesa, llaves, pases o cookies. Sin reintentos. `ruff` excluye `frontend/`: compruébalo con `uv run ruff check --no-force-exclude frontend/scripts/*.py` (y `format --check`, y `mypy`).
- **Un guion que pasa sin comprobar nada es peor que uno roto:** cada comprobación nueva se pone en rojo con una mutación en una copia (`git archive`). Si la copia enlaza `frontend/node_modules`, constrúyela con `vite build`, **nunca con `npm run build`**: su `tsc -b` deja en `node_modules/.tmp` una caché con las rutas de la copia y el build real falla con `TS2742` hasta borrar `tsconfig.app.tsbuildinfo`.
- `capturas-movimiento.mjs` mide tareas largas y puede fallar solo (un 63 ms contra 50): una mutación se da por buena cuando lo que falla es lo mutado, no con ver el código 1.

## Al quitar una ruta de `contrato.py` (trampas de T-3.3)

1. Saca también la ruta de `RUTAS_DE_CONTRATO` en `tests/unit/test_contrato_ciclo.py` (la suite completa lo avisa con tres fallos `test_con_credencial_una_ruta_de_contrato_es_un_404`; el archivo de la tarea no).
2. `npm --prefix frontend run sincronizar` falla sin `frontend/node_modules`; con `| tail` el error se pierde y `api.d.ts` queda sin regenerar (la CI `contrato` falla). Corre antes `npm --prefix frontend ci` y comprueba que `git status` muestra **`api.d.ts` y `mocks/openapi.json`** si la ruta cambió sus respuestas.

## Al retirar una ruta, un campo o un estado ya construidos (trampas de T-4.26)

1. **Los pisos de conteo de rutas fallan lejos del archivo que tocaste.** Antes de la suite completa, `grep -rn "len(RUTAS\|len(ESCENARIOS\|len(RUTAS_MESA" tests/` y ajusta cada `>=`/`==` al número de hoy (T-4.26 olvidó `test_aparatos_personal.py` y lo encontró la suite al 11 %). `scripts/probar_contrato.py` tiene sus `MINIMO_*` (carril I): mira cuánto margen queda en su salida («operaciones probadas: N (mínimo M)») y avísalo si queda poco.
2. **Una prueba de carrera que pausa con `monkeypatch` se ata al nombre de un paso interno** (`ciclo.terminar_solicitudes_de_la_sesion`): al retirar el paso, muévela al primero que quede **después** del mismo candado (hoy `ciclo.servicio_orden.cerrar_ordenes_armando` en `_terminar`) y comprueba que la conexión de enfrente sigue esperando (`_esperar_bloqueo`).
3. **Si las filas se quedan (regla dura 9) y la lista cerrada del contrato se encoge, filtra toda lectura** con un solo predicado (`sesion.llamada_de_un_comensal`): el piso, su versión, el detalle, las listas, el resumen, la acción por id (404) y lo que se calcula de ellas (la última acción de la mesa, que la ronda 1 encontró sin filtro). Pruébalo escribiendo la fila vieja con la fábrica y exigiendo que no salga en ninguna, con el 304 de la versión.
4. **Un campo de respuesta que el cliente de antes lee sin comprobar no se quita en el mismo despliegue** (ronda 1, A1): una pestaña abierta durante el despliegue sigue con el JS viejo. Por cada campo que quites, `git grep -n "<campo>" <commit-anterior> -- 'frontend/src/*.ts*' ':!*.test.*' ':!frontend/src/mocks/*'`: si lo lee como lista u objeto (`.length`, `.map`, `.some`, `x.y`), se queda con un valor neutro, opcional y `deprecated` una versión más (`_obsoleto_sin_default` de `app/schemas/personal_op.py`), con una prueba de que sale vacío; si sólo lo compara (`undefined > 0`) o lo pide por una ruta que da 404, puede salir.
5. **`scripts/escanear_secretos.py arbol` falla con `ErrorDeHistorial`** si hay archivos borrados que no están en el índice: córrelo después de `git add -A`.

## Pantallas de entrada y cuenta del comensal (trampas de T-3.15)

1. **Con relojes simulados, el foco al título llega tarde:** `useFocoEnTitulo` corre su efecto de montaje después del primer `userEvent` y le roba el foco al campo (se escribe sólo la primera letra). Tras `findByRole('heading')` y antes de escribir, `await avanzar(10)`.
- **Una carrera entre dos lecturas de una pantalla con canal (heredado de T-3.7):** no la reproduzcas con un `cambio` de versión inventada: el canal repite la lectura a los 300 ms cuando la respuesta no trae la versión anunciada y la tapa. Dispárala con una lectura **sin anuncio** (`ocultar(true)` y `ocultar(false)` de `personal/utilesPrueba.tsx`, una acción o el modo degradado) y retén una de las dos lecturas con una compuerta (`frontend/src/personal/heredado-piso-t37.test.tsx`).
2. **Una pantalla de espera sin línea** (hoy, la del aparato del personal que espera su autorización) usa `iniciarSondeo` de `compartido/eventos/sondeo.ts`, no `iniciarCanal`; su vitest de pestaña oculta es `sondeo.test.ts`. Un 403 `FUERA_DE_LA_MESA` (lectura, `fin` por `retirado` o acción de orden o cuenta) pasa por `useEntrada.fueraDeLaMesa`: pone la pantalla y detiene el canal.
3. `frontend/scripts/capturas-comensal.mjs` mide 375×667 y 820×1180 las pantallas `t315-*`; `window.__sim` deja que Playwright haga lo del personal.


## Acciones del personal sobre una mesa (trampas de T-3.11)

1. **Usa `tests/op_mesa_pruebas.py`** (fixture `ceiba`: mesa 7, Marisol mesera y Ernesto capitán, comensales que piden por HTTP y `en_mesa`/`en_miembro` que mandan la sesión que se ve). Impórtala con `from tests.op_mesa_pruebas import ceiba` y `__all__ = ["ceiba"]` para que ruff no la quite.
2. **La ronda 1 espera a todos los miembros:** si el único comensal (o el último) confirma, la comanda sale sola. Para probar algo sobre una orden confirmada **sin enviar** (mandar la ronda, quitar, cancelar sin comanda), deja a otro comensal armando; para tener cargos de un recién llegado, que entre **después** de la ronda.
3. **Un cambio sólo de la cuenta** se prueba con `servicio_sesion.leer_estado` antes y después de un `UPDATE` directo: `huella` igual y `etag_del_miembro` distinto sólo para su dueño (las acciones del personal mueven la última acción y cambian el `ETag` de todos, lo que esconde el fallo).
4. **Un campo nuevo en un esquema de respuesta sale requerido en `api.d.ts`** (aunque tenga valor por omisión) y rompe los mocks tipados de `frontend/src/mocks/`. Tras `sincronizar`, corre `npm --prefix frontend run build` (no `tsc -p frontend`, que no los revisa) antes del push.
5. **Nunca elijas «el segundo» de una lista ordenada por `id`:** los ids son UUID aleatorios y la posición cambia entre corridas (pasa en local y falla en la CI). Identifica la fila por diferencia (los ids de antes contra los de después) o por un dato propio.
6. **La mesa pagada sin limpiar:** se arma con `_pagada` de `tests/integration/test_mesa_por_limpiar.py` (ronda servida, cerrar, validar). La espera y su aviso los retiró T-4.26: un aviso viejo se escribe con `fabricas.crear_llamada(..., motivo="mesa_por_limpiar")` y ninguna lectura del piso lo ve (`sesion.llamada_de_un_comensal`).
7. **Un cargo repartido a mano** (`RepartoCargo`): la fila que crea la app es la `posicion = 1`, así que la que añadas lleva 2 o más. Con dos iguales el centavo del resto va según el id, y la prueba pasa o falla según la corrida. Un precio con centavos impares (33.33) se pone en `platillo` **antes** de pedir: INV-3 no deja tocar un ítem confirmado.
8. **«No se escribió nada»** se prueba con una foto de cada fila de la mesa y su `xmin` (`_foto` en `tests/integration/test_pago_total_visto.py`): cambia aunque se reescriban los mismos valores.
9. **«La hoja se cerró» puede ser obra de la línea** (pantalla del personal con el simulador): el aviso trae la mesa ya cambiada y quita la hoja aunque el código no la cierre. Para probar que la cierra el toque o la respuesta, `op.silenciarAvisos()` antes. Y un `$` seguido de letras o números en el título de un `it.each` se interpola (`$552` sale «undefined»).

## Pasadas en navegador del personal y del panel (trampas de T-3.29)

- **Un texto que existe en dos pantallas no dice en cuál estás.** Antes de contar o de esperar un texto, espera un elemento que sólo exista en la pantalla de destino (un botón con su `aria-label`). Una llamada sale en el detalle y en la lista.
- **Playwright espera a que el elemento esté quieto antes del clic.** Una tarjeta con animación infinita (`.resaltada` late 10 s) retrasa el clic ese tiempo; no es un fallo.
- **Una prueba de «desmontar» llama a `unmount()`**, y la de un `fin` de la línea no hace fallar a la vez todas las lecturas: si las dos cosas cambian juntas, la prueba pasa aunque se rompa la que dice probar.
- **Todo `UPDATE` o `DELETE` masivo de un servicio lleva una prueba con dos restaurantes** (el de la acción y otro con filas iguales que no deben tocarse): en T-3.27, «descartar los códigos pendientes» sin el filtro por restaurante pasaba todas las pruebas.

## Contadores en memoria y carreras (trampas de T-4.13)

- **Una prueba de carrera que sólo espera el candado no ve «anotar después del `commit()`»:** el `commit()` vuelve antes de que la otra conexión lea, y la mutación pasa. Envuelve el `commit()` de las dos sesiones con uno que duerma tras confirmar (`_lento` en `tests/integration/test_tope_entradas.py`) y comprueba con las dos mutaciones (comprobar antes del candado; anotar tras confirmar) que la prueba falla.
- **El tope de personas nuevas por red y mesa (T-4.13) corta a la 8.ª entrada de una mesa desde la misma IP** (todas las pruebas comparten cubo). Una prueba que llena una mesa por HTTP y prueba otra cosa (mesa llena, límites, filas por sesión) lleva `@pytest.mark.usefixtures("sin_tope_de_entradas")`; para IP distintas, `tests/borde.py`.

## Lo que deja el piso y una sola acción en vuelo (trampas de T-4.18)

- **La versión de `GET /op/mesas` cambia con cualquier cierre de sesión.** Para probar que algo deja el piso al liberar o limpiar una mesa, compara el dato que lo cuenta (un contador de `MesaOp`, la lista del detalle), no sólo el `ETag`: la versión cambiaría igual sin el arreglo. Y al revés, para probar que algo **ya no** es del piso (las filas que quedaron de lo que retiró T-4.26), deja la mesa quieta y exige el 304 con el `ETag` de antes (`test_op_revision.py`).
- **«Una sola acción en vuelo» de un botón del comensal que llama a `entrar` no se prueba de punta a punta:** `entrarUnica` ya deduplica por código y la prueba pasa sin la guarda del botón. Monta la pantalla sola con un `vi.fn()` y dos `click()` dentro de un mismo `act`, y mírala fallar sin la guarda.
- **Un `UPDATE` nuevo bajo el candado de la sesión puede cruzarse con quien bloquea la fila primero y después toca la sesión** (T-4.18, A1): una marca o cualquier FK hacia `sesion_grupal` pide `FOR KEY SHARE`, que choca con un `FOR UPDATE`. Al añadir una escritura sobre filas hijas desde una transición de la sesión, busca a todo el que escribe esas filas y pruébalo a la vez con dos conexiones en los dos órdenes (una pausa con `monkeypatch` tras el primer candado, como `test_llave_mesa_carreras.py` con `ciclo.servicio_orden.cerrar_ordenes_armando`, el primer paso de `ciclo._terminar`, o una tercera conexión con la sesión), y mírala morir con `deadlock detected` sin el arreglo.
- **En SQLAlchemy, `with_for_update(key_share=True)` sin `read=True` es `FOR NO KEY UPDATE`; `FOR KEY SHARE` es `read=True, key_share=True`** (T-4.18, ronda B). Antes de escribir en un docstring el candado que toma una consulta, compílala (`str(consulta.compile(dialect=postgresql.dialect()))`), y prueba que no espera a quien no debe: una conexión con el candado que debería convivir, sin confirmar, y la acción con `asyncio.wait_for(..., 3)`.

## Al cambiar la firma de un ayudante de `tests/` (trampa de T-4.22)

`uv run mypy` revisa sólo `app/` y `scripts/` (`pyproject.toml`): un argumento retirado de un ayudante (`escanear(..., alias=)`) no falla en la puerta estática, sino como `TypeError` en la suite, y sólo en la prueba que lo usa. Antes de correr la suite, busca los llamadores por el **argumento** viejo, no sólo por el nombre: `grep -rn "escanear(.*alias" tests`. Y `scripts/probar_contrato.py` se corre contra una API con `LIMITE_ADMIN_POR_IP=1000000` (su cabecera lo dice): sin eso, cada ruta nueva de `/admin` acerca la pasada sin credencial al 429.

El hook de formato de la sesión corre `ruff --fix` después de cada `Write`/`Edit`: **un import que todavía no se usa desaparece**. Añádelo en el mismo cambio que su primer uso (o vuelve a ponerlo después); síntoma, un `NameError` en la prueba nueva. Y una prueba de servicio que espera un `ErrorCarta` guarda antes los ids que necesite: el `rollback()` del error expira las filas cargadas (`MissingGreenlet` al leer `mesa.codigo_publico` después).

## La llave de la mesa en el teléfono (T-4.24)

1. **El simulador de entrada tiene dos modos.** `crearServicioEntradaSimulado()` por omisión es `legado`: `ver` dice `soy_comensal: true` y `entrar` sienta a quien llegue, así que las pruebas de lo que no cambió siguen valiendo. Con `modo: 'llave'` es el servidor de la Spec 004: `ver` no escribe, `entrar` sin llave sólo reanuda (si no, 409 `LLAVE_NECESARIA`) y se une con `unirse` tras `darLlave({ cifras, secreto, cupo })`. El ayudante es `comensal/llave/utilesPrueba.tsx` (`montarVisita`, `unirseConCifras`, `almacenArmadoDePrueba`). Quien arme a mano un `ServicioEntrada` esparce `sinLlaves` (de `mocks/servicioEntradaSimulado.ts`).
2. **Un ayudante de prueba dentro de `src/comensal/` se llama `utilesPrueba.tsx`**: `entrada-aislamiento.test.ts` prohíbe que el código del comensal importe `/mocks/` o `/admin/` y sólo exenta ese nombre.
3. **El secreto de una llave y las cifras jamás van a un almacén** (AC-42.11): `llave-enlace.test.tsx` y `llave-armado.test.ts` lo fijan; un almacén de prueba se crea **una vez** (`() => memoria`, no `() => almacenamientoEnMemoria()`, que daría uno nuevo en cada acceso).
4. **`/m/llave` y `/m/mesa` no son códigos de mesa** (los códigos miden ≥ 22): `Area.tsx` los atiende antes de validar. Un `navigate` que limpia la dirección usa el `pathname` del enrutador, no el de `window.location` (en `MemoryRouter` no coinciden).
- **Un efecto que escucha `controllerchange` (u otro aviso que ocurre una sola vez) puede montarse después del aviso** (T-4.36): al registrarse mira también si ya pasó, y la prueba fuerza los dos órdenes con una respuesta retenida (`menu/menu-pwa.test.tsx`, «primera visita»). Una carrera así no sale repitiendo en una máquina cargada (0 de 120): en Chromium se fuerza con un proxy que retrasa la respuesta (20 de 20).
- **Una prueba con `mocks/servicioEntradaSimulado` pasa por dos caminos a la vez:** `salir` manda también `fin: retirado` por la línea. Para probar el camino de la respuesta, pide `linea: { modo: 'no_existe' }` (T-4.36: la mutación sobrevivía).
- **Para probar «una sola vez», que lo repetible pueda repetirse; para probar el azar, fija la suerte en un extremo** (T-4.36): con `fallarUnaVez` el segundo intento acierta y un bucle de reintentos no se ve (deja fallos de sobra en la cola); con `Math.random` en 0.5 un ±20 % no cambia nada (una prueba con 0 o 1). Y `iniciarSondeo` deja que `Retry-After` **sustituya** al retroceso: un 503 con «en 2 s» preguntaría cada 2 s; quien quiera espaciar pide `retryAfterComoMinimo`.

## Borrar filas para limpiar (T-4.38)

La base rechaza borrar filas con historial (`restaurante`, `mesa`, `sesion_grupal`, `platillo`… la lista está en 03 §5.1) con `R9001`. Una prueba que confirma datos de verdad los limpia con el **único** ayudante, y el `commit()` va fuera del bloque:

```python
from tests.borrado_pruebas import borrado_fisico

async with async_session() as s:
    async with borrado_fisico(s):          # AsyncSession, AsyncConnection o asyncpg
        await s.execute(text("DELETE FROM sesion_grupal WHERE restaurante_id = :r"), {"r": rid})
        await s.execute(text("DELETE FROM restaurante WHERE id = :r"), {"r": rid})
    await s.commit()
```

- Nadie más escribe `carta.borrado_fisico`: lo vigila `tests/integration/test_borrado_fisico.py` en todo el código, el del frontend y `.github/` incluidos. Con una conexión AUTOCOMMIT el ayudante lanza `RuntimeError`: `SET LOCAL` no hace nada fuera de una transacción.
- **Primero las sesiones y después el restaurante** (lo pedido retiene a los platillos: `RESTRICT`). Las órdenes confirmadas se van con su sesión: no hace falta desbloquearlas.
- **Un `usuario` también lleva candado**, y no cuelga de su restaurante: bórralo en el mismo bloque.
- El rechazo llega como `DBAPIError`, no como `IntegrityError` (`sqlstate_de(error) == "R9001"`), y aborta la transacción: si la prueba sigue, provócalo dentro de `begin_nested()`.
- No necesitan el ayudante quitar un ítem que se arma, `reparto_cargo`, las tablas con purga propia ni lo que se deshace con la transacción de la prueba.

## La mesa y el personal (trampas de T-4.23)

- **Un dueño en datos confirmados deja su `usuario`:** `crear_operador` sobre `mesa_confirmada` borra al operador con el restaurante, pero el `usuario` no cuelga de él y rompe después `test_dos_operadores_existentes_no_se_confunden` (cuenta usuarios). Usa `llaves_confirmadas.dueno(sesion, mesa)` de `tests/llave_pruebas.py`, que `borrar_duenos_creados` limpia al final de cada prueba. Si ya quedó uno: `BEGIN; SET LOCAL carta.borrado_fisico = 'si'; DELETE FROM usuario u WHERE NOT EXISTS (SELECT 1 FROM operador_restaurante o WHERE o.usuario_id = u.id); COMMIT;` en `carta_test`.
- **Un tope nuevo que salta antes que uno viejo** (el de 40 piezas por orden frente al de la cuenta): las pruebas del viejo que usan cantidades grandes empiezan a dar el código nuevo. Antes de la suite, búscalas (`grep -rnE --include='*.py' "cantidad.{0,4}(4[1-9]|[5-9][0-9])|, (5[0-9]|7[0-9]|9[0-9])\)" tests`) y aísla el tope viejo subiendo el nuevo con `monkeypatch.setattr(orden, "TOPE_PIEZAS", 10_000)` y una línea que diga por qué.
- **«No lo conozco» sigue el orden de llegada (T-4.27, AC-42.27):** sólo se duda de quien entró **después**, así que en `ceiba.comensales(n)` y en `mesa_real.comensal()` (entran en el orden de la lista) quien duda va antes que la persona; si no, 409 `ENTRO_ANTES_QUE_TU`. «A la vez» se fuerza con `UPDATE miembro_sesion SET unido_en = :t` y `commit()`. Dos trampas de la escena: «Dar entrada» con la mesa ya abierta pide la `sesion_id` que ve el personal (`_dar_entrada(c, sesion_id)`; sin ella, 409 y ninguna `cifras`), y una envoltura de error lleva `Cache-Control: no-store`, no el `private, no-store` de la respuesta buena.
- **Una hora que ordena a las personas de una mesa (`unido_en`) se toma después del candado de la sesión** (`entrada._hora_de_entrada`, ronda 1 de T-4.27), nunca con la `momento` del principio de la petición: con ella, quien confirmaba después quedaba «antes». Su carrera se prueba al revés que las de candado: pausa a uno **antes** del candado (`monkeypatch` de `entrada._ajustes`), deja que el otro entre y confirme, suelta, y compara el orden guardado con el orden de commit (`test_unido_en_es_el_orden_en_que_cada_quien_entro_a_la_mesa`).
- **`pytest -p no:logging` quita `caplog`:** acorta la salida, pero 46 pruebas dan `fixture 'caplog' not found` (errores, no fallos). Para la suite antes del push, sin esa opción.
- **Lo que una acción decide leyendo sin candado al empezar** (la marca de la mesa en la ventana de la variante cómoda) y otra escribe en la misma transacción que cierra la sesión que la primera espera, se vuelve a leer **después** del candado. La carrera se prueba en orden fijo: pausa a A dentro de su candado (`monkeypatch` de un paso suyo, como `ciclo.terminar_solicitudes_de_la_sesion`), lanza B, `_esperar_bloqueo`, suelta; y mírala fallar sin la relectura (`tests/integration/test_entrada_personal_carreras.py`).
- **«Este texto no sale a Sentry» se prueba con el texto armado de mitades y fuera de la función** (T-4.29): cada marco del evento lleva las líneas de código de alrededor, y una dirección escrita entera en la prueba aparece ahí aunque el servicio no la filtre. Constante del módulo (`SECRETO = "secreto" + ".example"`) y `SECRETO not in repr(eventos)`.
- **`now()` no avanza dentro de una prueba** (es una sola transacción): filas creadas en vueltas distintas salen con la misma hora, y un corte por «las más nuevas» elige al azar y falla a veces. Da a cada fila su hora (`max(creada_en) + 1 s`, `_otra_comanda` en `test_g1.py`, T-4.29). Tampoco la mueve un reloj inyectado: si la prueba lo adelanta más que lo que dura una memoria del proceso, la memoria caduca, la consulta sigue trayendo la misma fila y parece un aviso repetido (quita esa fila de en medio antes de adelantar).
- **Un lote de mutaciones empieza por el control sin mutar, en la misma copia y con la misma base:** sin él, una base que no existe se lee como «todas mueren» (T-4.29). Y vacía esa base entre una y otra: una mutación que rompe la limpieza deja filas, y las siguientes «mueren» por eso (T-4.38; se ve porque fallan siempre las mismas pruebas).
- **`tests/integration/test_g1.py` toma un candado advisory global de la base** (`pg_try_advisory_lock`, `alertas.CANDADO_G1`): dos corridas a la vez sobre la **misma** base de pruebas (dos sesiones, o la suite y `pytest tests/integration/test_g1.py`) se quitan el liderazgo y fallan. Corre una a la vez o con otra base (`TEST_DATABASE_URL`). **Una prueba que enciende Sentry** (`observabilidad.iniciar`) reinicia el tope por minuto (`observabilidad.limitador = LimitadorDeEventos()`), pasa la **clase** de su transporte (`tests/unit/test_observabilidad.py::TransporteEnMemoria`, que guarda sobres enteros, no sólo eventos) y termina con `sentry_sdk.init()` para no dejarlo encendido a las demás.

## Reescribir una lectura sin cambiar lo que responde (T-4.30)

- **Compara contra el código de antes, nunca contra una copia del nuevo:** cópialo tal cual (`git show <commit base>:app/services/<x>.py`) a `tests/<x>_de_antes.py`, cambiando sólo las importaciones (`# ruff: noqa`, `# mypy: ignore-errors`), y compara el servicio y el HTTP; para el HTTP, `monkeypatch` de las funciones nuevas con las viejas y la misma petición (el ejemplo, `test_foto_del_piso_igual.py` de T-4.30, está en el historial de git). Comprueba con mutaciones de la lectura nueva que la comparación falla. Esa copia no se edita: si la salida cambia a propósito, la prueba se retira con su tarea.
- **Datos escritos directo en la base para recorrer todas las fases:** con asyncpg, un parámetro que aparece en más de un sitio (un `CASE`, un `VALUES`) da `inconsistent types deduced for parameter`; ponle `CAST(:x AS text|boolean|integer)` en **cada** uso. Los CHECK y disparadores siguen mandando: un ítem nace `vigente` y se cancela después de confirmar la orden (INV-3), un retirado lleva `retirado_en` y una cuenta cerrada o pagada sus horas.
- **Una sentencia armada al importar el módulo congela lo que una prueba parchea** (`permisos.ROLES_DUENO`): lo que se decide en el momento de leer se arma por llamada.
- **Una lectura compartida entre peticiones** (un futuro que esperan otras) se prueba sin base: `leer_foto` sustituida por lecturas que esperan cada una su `asyncio.Event`, y una mutación por regla (generación tomada después, sin comprobar la generación, la foto esperada contada como recién leída, el error del líder pasado a quien espera) (`tests/integration/test_vuelo_del_piso.py`).
- **Esa prueba sin base no ve el pool** (ronda 1 de T-4.30): con un doble de sesión sin conexión, «se anuncia antes de tener conexión» pasaba, y con un worker real 40 peticiones esperaban al canal, que hacía cola en el pool que ellas mismas ocupaban (503 en otros restaurantes). Lo que espera a otra tarea mientras retiene un recurso compartido se prueba también con el recurso al mínimo: un motor propio con `pool_size=1, max_overflow=0` y un `pool_timeout` corto, la conexión única tomada por la «petición» y el otro lector lanzado antes; la petición debe terminar dentro de un plazo (`tests/integration/test_vuelo_del_piso_pool.py`). El doble de sesión tiene que imitar `await sesion.connection()` (con una cola opcional), o la prueba no ve el orden.
- **Contar sentencias** para fijar «una por tabla, no una por mesa»: `event.listen(sesion.bind.sync_engine, "before_cursor_execute", …)` sin `SAVEPOINT`, `RELEASE` ni `ROLLBACK` (los pone la transacción de la prueba), con el mismo número para 6 y para 40 mesas ocupadas armadas con las mismas fases (`test_sentencias_del_piso.py::contar_sentencias`).
- **Al retirar una prueba que comparaba con el código de antes**, escribe en el mismo commit la que fija los valores: la cuenta de sentencias no vigila el contenido (T-4.32: casi todas las mutaciones de la foto del piso pasaban).
- **Para probar que un aviso nuevo sustituye a otro**, comprueba también que el de antes ya no está: que el nuevo aparezca no lo demuestra (T-4.32, una mutación sobrevivió así).
- **Mutaciones sin tocar el árbol de trabajo:** copia el árbol con sus cambios sin commit con un índice temporal (`GIT_INDEX_FILE=<tmp> git add -A && git write-tree`) y `git archive <árbol> | tar -x -C <copia>`, aplica la mutación en la copia y corre `<repo>/.venv/bin/python -m pytest -p no:cacheprovider` desde ella con `ENTORNO=pruebas` (así `app` se importa de la copia). Una por regla; la copia sin mutar tiene que pasar.

## Permisos que cambian y quién actúa (trampas de T-4.46)

- **Un permiso leído antes del candado se prueba con la petición ya esperando:** una conexión tiene la mesa, la acción llega a la cola (`_esperan`), otra cambia el permiso y confirma, y entonces se suelta la mesa. Prueba los dos órdenes y di quién gana en cada uno (`tests/integration/test_permisos_carreras.py`). Llamar una cosa después de la otra no ve el hueco.
- **Prueba cada espera, no sólo la primera.** La acción puede esperar la mesa y luego la fila del permiso: retén también esa fila y cambia mientras tanto todo lo demás que decide (rol, alta, aparato). Con `FOR SHARE` y un `JOIN` en la misma sentencia, PostgreSQL relee al despertar sólo la fila que tomó, y los tres casos daban 200.
- **Que un candado sea compartido se prueba con dos acciones a la vez:** la primera en pausa con el candado tomado y la segunda, sobre otra mesa, tiene que terminar. Sin esa prueba, cambiar `FOR SHARE` por `FOR UPDATE` no se nota.
- **Una guarda que lee el código fuente se prueba a sí misma:** una prueba por cada camino que dice ver (alias, método de la tabla, texto partido), añadido al código de hoy; y su docstring dice lo que no ve.
- **Si quitar una línea no pone nada en rojo, antes de escribir la prueba busca si otra capa ya lo hace** (`private, no-store` lo pone `cabeceras.py` en todo `/admin`): entonces la línea sobra.
- **Una prueba de servicio que libera con cargos actúa como la dueña** (`de_operador(...)`), y ese operador se crea **antes** de la primera llamada que se espera que falle: el servicio hace `rollback` y leer después un objeto del ORM da `MissingGreenlet`.
- **El servidor simulado niega lo mismo que el real, no sólo esconde el botón:** «Liberar con cargos» sin el permiso da 404 en `servicioOpSimulado`; lo que hace el dueño desde su panel va dentro de `comoDueno(() => …)`.
