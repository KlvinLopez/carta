# Pruebas de carga (T-4.4)

Robots que hacen lo que hace la app, para los escenarios de [02 §10.3](../../docs/plan/02_Arquitectura_v1.md). Sin dependencias: Node 22 y el entorno de Python del proyecto. Procedimiento: [05 §7](../../docs/plan/05_Operacion.md) y el skill `/carga`. Primera medición: [`docs/plan/perf/2026-12-19-carga-local.md`](../../docs/plan/perf/2026-12-19-carga-local.md).

| Archivo | Qué hace |
|---|---|
| [`../../scripts/sembrar_carga.py`](../../scripts/sembrar_carga.py) | Siembra los restaurantes `carga-NNN` (mesas, personal con PIN, un aparato autorizado por corrida) con los servicios reales y escribe el manifiesto con sus credenciales **fuera del repositorio**. `--solo-liberar` deja libres las mesas entre corridas. |
| [`carga.mjs`](carga.mjs) | Los escenarios. Una línea JSON por corrida: latencias por clase de SLO y por ruta, cambio visible, CPU y memoria de los workers (por `/proc`, sólo en local), ráfagas por IP en ventanas de 10 s. |
| [`conexion-callada.mjs`](conexion-callada.mjs) | Levanta la orden del `Dockerfile` con un proxy delante que reutiliza conexiones, cuenta los `POST` que fallan con 502 cuando uvicorn cierra la suya (T-4.136), mide el apagado y escribe su informe. |
| [`lib/robots.mjs`](lib/robots.mjs) | El personal (aparato + PIN, línea `/op/eventos`, lee `GET /op/mesas` y `GET /op/comandas` con su ETag en cada aviso; la actora atiende, sirve, valida pagos, limpia y da la llave) y los comensales (escanean, entran con la llave, piden, confirman con `Idempotency-Key`, llaman al mesero, cierran su cuenta). El ciclo de la mesa se repite hasta el final. |
| [`lib/canal.mjs`](lib/canal.mjs) | La misma regla que `frontend/src/compartido/eventos/canal.ts`: lectura sólo si la versión no es la suya, repetición a los 300 ms, reconexión al azar tras un corte, modo degradado. |
| [`lib/red.mjs`](lib/red.mjs) | HTTP y SSE con cookies; la IP del robot (en local hace de borde); **sólo** contra `127.0.0.1`, `localhost` o `staging.carta.cooking`. |
| [`explicar.py`](explicar.py) | `EXPLAIN (ANALYZE, BUFFERS)` de cada sentencia que emiten las rutas calientes, en una transacción que se deshace; la que lee una tabla entera se repite con `enable_seqscan = off` para saber si le falta un índice. |
| [`avalancha.py`](avalancha.py) | 2,000 avisos de una mesa contra el `Canal` real, con y sin el intervalo entre lecturas. |
| [`registro.py`](registro.py) | Cuenta en el registro de la API de una cola las caídas de la escucha (aparte las de un worker que se apaga), los plazos de candado, el pool lleno y los 5xx. |
| [`constantes.py`](constantes.py) | Imprime la línea `constantes` del archivo de datos: los plazos, topes, intervalos y el pool tal como están en el código, para que el informe no copie ninguno a mano. |
| [`informe.mjs`](informe.mjs) | Escribe el informe con las líneas JSON: ninguna cifra a mano. |
| [`local/`](local/) | Los generadores de antes (modelo de capacidad, entrega por eventos, cabecera del borde, líneas en staging). `local/medir.mjs` y `local/eventos/conexiones.mjs` entran con el código de la mesa, que desde la Spec 004 ya no une a nadie: para entrar usa `carga.mjs`. |

Los manifiestos, las cachés de miembros y las salidas locales no se suben (`.gitignore`).
