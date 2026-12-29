---
name: carga
description: Cómo correr las pruebas de carga de Carta (robots de pruebas/carga/carga.mjs, escenarios de 02 §10.3, informe generado en docs/plan/perf/) en local y contra staging. Úsala cuando el usuario diga "/carga", "prueba de carga", "corre k6" o antes de abrir el primer restaurante.
---

# /carga — local o staging, nunca producción

> Fuente de verdad: [`docs/plan/05_Operacion.md`](../../../docs/plan/05_Operacion.md) §7 (procedimiento) y
> [`docs/plan/02_Arquitectura_v1.md`](../../../docs/plan/02_Arquitectura_v1.md) §10.3 (escenarios y objetivos). Esta skill no los duplica.
> Los generadores los dejó **T-4.4**: `scripts/sembrar_carga.py`, `pruebas/carga/carga.mjs` (robots; k6 no tiene SSE y en la sesión de nube no corre un binario descargado), `pruebas/carga/explicar.py`, `pruebas/carga/avalancha.py` y `pruebas/carga/informe.mjs`. Primera medición: [`docs/plan/perf/2026-12-19-carga-local.md`](../../../docs/plan/perf/2026-12-19-carga-local.md), que trae los comandos de staging con su duración.

## Reglas

1. **Sólo contra staging** (`https://staging.carta.cooking`). Nunca contra `carta.cooking`: sembraría restaurantes falsos y gastaría cuota real. Si la `BASE` que te pasan no es staging, detente.
2. **No instales nada en los servidores** (ni k6 ni herramientas en Railway o en la VM). k6 corre en la máquina de quien lanza la prueba (o en un contenedor efímero local); el servidor sólo se mide por fuera.
3. Avisa a Calvin antes de correrla: 1,000 clientes durante 10 min pueden disparar CPU y alertas, y el límite de tasa de Cloudflare puede cortar la prueba.
4. Lo que siembre `sembrar_carga.py` va sólo a la base de staging; no toques restaurantes reales.
5. **Tope de entradas por red (T-4.13):** más de 6 personas nuevas por mesa desde una misma IP (o todas en el cubo `DIRECTO`, sin la cabecera del borde) no entran por la ventana de la variante cómoda (`LLAVE_NECESARIA`; desde la Spec 004 las solicitudes ya no existen y con una llave nadie queda fuera por el tope). Una prueba de carga por la ventana necesita `TOPE_ENTRADAS_POR_RED` alto en staging (cota 50) o repartir las personas entre más mesas.

## Procedimiento (05 §7)

**Entrar a una mesa exige la llave** (Spec 004): los robots del personal entran con el aparato y el PIN del manifiesto, dan la llave («Dar entrada») y los comensales entran con su secreto. El manifiesto (credenciales de prueba) vive **fuera del repositorio** y nunca va al chat.

```bash
# Local: base nueva con «carga» en el nombre (el hook no deja borrar bases) y la API con 2 workers en 2 núcleos
psql "$DATABASE_URL_SYNC" -c "CREATE DATABASE carta_carga_<algo>"
export DATABASE_URL=…/carta_carga_<algo> ENTORNO=desarrollo && uv run alembic upgrade head
uv run python scripts/sembrar_carga.py --restaurantes 100 --mesas 20 --salida $SCRATCH/manifiesto.json
psql "$DATABASE_URL_SYNC" -c ANALYZE   # y antes de cada corrida: con la base recién sembrada y sin estadísticas, PostgreSQL gastó 73 % de un núcleo en vez de 11 % (T-4.87)
nohup taskset -c 0,1 .venv/bin/uvicorn app.main:app --workers 2 --timeout-graceful-shutdown 3 --no-access-log > $SCRATCH/api-$(date -u +%H%M).log 2>&1 &   # su PID en el scratchpad
uv run python scripts/sembrar_carga.py --solo-liberar          # antes de cada corrida: mesas libres, comandas servidas
taskset -c 2 node pruebas/carga/carga.mjs --escenario sabado --manifiesto $SCRATCH/manifiesto.json --padre <pid del maestro de uvicorn> --restaurantes 20 --ciclo-s 900 --etiqueta barrido-20 >> datos.jsonl
uv run python -m pruebas.carga.explicar --manifiesto $SCRATCH/manifiesto.json --salida $SCRATCH/explicar.jsonl   # EXPLAIN ANALYZE, ≤ 20 ms (los logs de la app van a stdout)
uv run python -m pruebas.carga.avalancha > $SCRATCH/avalancha.jsonl && cat $SCRATCH/explicar.jsonl $SCRATCH/avalancha.jsonl >> datos.jsonl
python3 -I pruebas/carga/registro.py <log de la API> datos.jsonl <hora del arranque de la API> >> datos.jsonl   # caídas de la escucha, 503, 5xx
uv run python -m pruebas.carga.constantes >> datos.jsonl   # las constantes del código que cita el informe: sin esta línea no genera
node pruebas/carga/informe.mjs --datos datos.jsonl > docs/plan/perf/<fecha>.md                 # ninguna cifra a mano
```

Escenarios (`--escenario`): `sabado` (restaurantes en pico con el ciclo completo de la mesa: mixto, personal, umbral B11), `rafaga`, `lineas` (con `--redesplegar-en T`: un `SIGHUP` al maestro de uvicorn reemplaza los workers uno a uno, como un despliegue; con `--matar-escucha-en T`: la pérdida de la escucha, necesita `PGURL`, y el guion se niega con 2 si no es una base local con `carga` en el nombre), `degradado`, `confirmaciones`, `abuso`, `costo` (ms de CPU por ruta) y `candado` (una transacción colgada sobre la mesa). Cada corrida imprime una línea JSON.

**Colas de medición en local** (lo que costó corridas en T-4.4):

1. **Un archivo de log por arranque de la API** (`--no-access-log` y la salida a `api-<hora>.log`): si cada arranque reescribe el mismo, se pierde el registro de las corridas saturadas y `registro.py` no tiene qué contar.
2. **No edites un guion de cola mientras corre:** `sh` lo lee a medida que avanza y el cambio cae a mitad de una línea. Crea otro guion, mata el viejo por su PID y lanza el nuevo.
3. **No cambies `app/` mientras corre una cola con `--redesplegar-en`:** el `SIGHUP` arranca workers nuevos con el código que haya en el disco y la corrida mezcla versiones. Prepara el cambio y aplícalo al terminar la cola.
4. **Una corrida repetida con la misma etiqueta:** al juntar los datos, la anterior pasa a `previo-<etiqueta>` con su `motivo`; el informe la lista aparte («Corridas que no cuentan»).
5. **El «cambio visible»** cuenta con el criterio de T-3.20: una lectura (200 o 304) que empezó después de que terminó la escritura, o un aviso con el ETag propio al menos 1 s después. Una lectura que salió antes de la escritura no cuenta: sin eso aparecen colas de 10 s que no existen. **Dice cuándo leyó, no qué trajo** (T-4.87): cuenta una lectura que trae lo viejo, y deja fuera la que ya trae lo nuevo si el aviso llegó antes que la respuesta de la escritura (salían «3.8 s» y «14.8 s» que nadie esperó). Para saber si algo **se ve**, `visible.contenido` mira si el otro ya lo tiene en pantalla.
   **Un «→ 0» en una ráfaga propia suele ser del robot:** uvicorn cierra a los 5 s las conexiones quietas y la petición que la reutiliza en ese instante da `ECONNRESET`. Usa conexiones nuevas (`keepAlive: false`), que es lo que hace un teléfono tras un corte.
   **Dos `ETag` distintos no dicen cuál es el viejo.** `instrumentada.py` manda en `X-Carga-Foto` a qué hora empezó a leerse la foto de cada respuesta del piso, con un reloj común a los workers: se comparan esas horas (`piso_sin_cuadrar_…` en `robots.mjs`).
6. **Una cola que se añade después a los mismos datos** (como la serie de 40 mesas de B19) lleva su línea `{"tipo":"cola", "decision", "commit", "desde"}` escrita con `git rev-parse` y la hora del arranque de su API, y su propio `registro.py`: el informe toma el primer `registro` para los ajustes y lista uno por cola. Las corridas de 40 mesas se etiquetan `mixto-<N>x40` y el generador saca el umbral de ellas; un barrido se corta en la primera que no cumple (de menos a más). Una serie en otra máquina lleva su propio prefijo, su `contexto` con `tarea` y su sección (`b24-mixto-<N>x40`, 24 de diciembre de 2026): mezclarla con `mixto-` cambiaría el umbral de la serie anterior.

7. **Nada pesado mientras corre una cola** (la suite, la puerta, `mypy`, otra cola): PostgreSQL no está fijado a un núcleo y lo comparte la API. En T-4.30 el primer mixto del «antes» se solapó con pytest, no cumplió por eso y hubo que repetir la cola entera (queda como `previo-…`). Mientras corre, sólo ediciones ligeras.
8. **Medir un «antes» y un «después»** (T-4.30): `git worktree add <dir> <commit base>` y la API de [`pruebas/carga/instrumentada.py`](../../../pruebas/carga/instrumentada.py) con `CARGA_RAIZ=<checkout>` y `CARGA_CONTADORES=<carpeta fuera del repo>` (`uvicorn instrumentada:app --app-dir pruebas/carga`), y `carga.mjs --contadores <carpeta>`: la línea lleva lo que contó cada worker (de dónde salió cada foto y cada `GET /op/comandas`, y sus sentencias). Una API por fase, con su log y su línea `cola` con `fase`. `explicar.py --fase antes|despues` se corre con los dos códigos **uno tras otro sobre los mismos datos**: una cola cambia la base (sesiones, comandas servidas) y la comparación deja de valer.
9. **Las sondas frías de `costo`** (`op_mesas_304_frio`, `op_vuelta_fria`) necesitan `PGURL` y van en serie con `--n-frio` (150 por omisión), no con `--n`: lo que se cuente por petición se divide entre su propio `n`.
10. **Lo que agota el pool no se ve con 2 workers ni con lazo cerrado** (ronda 1 de T-4.30): una lectura compartida que se anunciaba antes de tener conexión dio 51 de 640 respuestas 503 (también en otro restaurante) con **un** worker, el pool de la aplicación y 40 lecturas a la vez con un aviso a mitad; los mixtos no lo vieron. Para un cambio que espera a otra tarea o retiene conexiones, corre también [`pruebas/carga/rafaga.py`](../../../pruebas/carga/rafaga.py) (un worker, líneas abiertas en dos restaurantes, `SECRETO_DEL_BORDE` en la API y `CARGA_SECRETO_BORDE` en el guion para que cada persona tenga su IP de prueba) en el código de antes y en el de después.

Comprobación: `node pruebas/carga/informe.mjs --datos <datos.jsonl> > /dev/null && echo ok` sale con 0 y el informe no tiene «sin corrida» en las filas que corriste.

**Staging** (`--base https://staging.carta.cooking`): no antes del lunes 21 de diciembre de 2026 y **cada corrida la avisa la maestra a Calvin**. La siembra de staging la hace Calvin (`ENTORNO=staging DOMINIO=staging.carta.cooking DOMINIO_PANEL=panel-staging.carta.cooking … --confirmo-staging --base-esperada <nombre>`: el guion se niega si `current_database()` no es ése, y sólo toca restaurantes `carga-NNN` cuyo propietario es el sintético de la siembra); para medir capacidad manda la IP de origen: la regla de Cloudflare corta a 300 peticiones por 10 s y los topes por IP de la app son constantes del código (paso 2 de «Lo que falta en staging» del informe). Para los restaurantes de 40 mesas basta una máquina con una excepción temporal para su IP (cuándo, registro B29); antes de subir de tamaño, comprueba en local con `--ip una` cuántos 429 da esa carga desde una sola IP. **El `304` se juzga con la `latencia_ms` del registro de `api`** (`scripts/railway.py logs api`), no con la del cliente, que lleva sumada la red (`red_ida_y_vuelta_ms` en la línea de la corrida). Sin `/proc` de Railway: la CPU sale del panel **Metrics**.

## Comparar dos versiones del código en local (T-4.93)

- **Con dos workers y pocas conexiones que se reusan, el reparto puede salir disparejo:** así, dos rondas del mismo código diferían hasta 2.0 veces, y con una conexión por lectura, entre 1.1 y 1.2. Abre una conexión por lectura (`max_keepalive_connections=0`), cuenta quién contestó con `X-Carta-Worker` (sale con `ENTORNO=pruebas`) y pon el reparto en el informe.
- **Alterna las rondas de antes y de hoy, y no llames mejora a lo que cambia menos de lo que difieren dos rondas del mismo código.** Ejemplo: `docs/plan/perf/2026-12-25-plan-con-la-base-chica.py --rutas --antes <copia de antes>`.
- **`explicar.py` planea con los valores puestos**: no ve el plan genérico de una conexión que ya repitió la sentencia (`/pruebas`, «El plan de una consulta»).

- **«Con la máquina ahogada» (T-4.94):** cada proceso que da vueltas va en su sesión (`setsid`). El núcleo reparte la CPU por sesión: ocho en la misma cuentan como uno, y la corrida sale igual que quieta. Comprueba cuántos núcleos ocuparon (`docs/plan/perf/2026-12-26-conexiones-muertas/reparto.py`).
- **Ahogada es donde se ve lo que cada petición retiene su conexión** (los 503 por falta de conexiones); con la carga normal no se nota. Una corrida de cada uno no dice nada: tres, alternadas, sin el medidor en ninguno, y **la regla escrita antes de ver los números**. Para saber de dónde sale, se mide además una transacción sola, quitando una pieza cada vez (`costo.py`, en la misma carpeta).

## Cuándo repetirla

Antes del primer restaurante y cada vez que cambie algo del camino crítico (sesión, sondeo, confirmación, ETags, pool de conexiones).

## Líneas de avisos en staging (ADR-018, verificaciones 1, 2, 5, 6b y 6c; T-3.20)

Las corre la **maestra** después de fusionar T-3.20 a `master` y de que staging despliegue, desde la sesión (fuera de Railway) y nunca contra producción (el generador se niega). Antes: `RAILWAY_DEPLOYMENT_DRAINING_SECONDS=5` en `api` (la crea Calvin en el panel; `scripts/railway.py estado` avisa si falta) y un restaurante de prueba en staging con al menos 3 mesas cuyos códigos van, uno por línea, en un archivo fuera del repositorio (`$CODIGOS`; los códigos no se suben). Generador: `pruebas/carga/local/eventos/lineas.mjs` (Node 22, sin dependencias). Resultados en `docs/plan/perf/AAAA-MM-DD-lineas-staging.md` con el commit desplegado.

```bash
cd pruebas/carga/local/eventos
B=https://staging.carta.cooking
node lineas.mjs --base $B --codigos $CODIGOS --verif 1 --miembros 2   # ≈ 13 min
node lineas.mjs --base $B --codigos $CODIGOS --verif 2 --miembros 2   # ≈ 13 min
node lineas.mjs --base $B --codigos $CODIGOS --verif 6b --miembros 2 --intentos 50
node lineas.mjs --base $B --codigos $CODIGOS --verif 6c --miembros 30 --duracion 300   # y, mientras corre:
uv run python scripts/railway.py redesplegar api --esperar
```

| Verificación | Qué mide | Pasa si |
|---|---|---|
| 1 · búfer del borde | Una línea a través de Cloudflare; cada minuto otro comensal cambia su alias y se mide cuánto tarda el `cambio`; la línea vive hasta 12 min con latidos | todo `cambio` en ≤ 1 s, latidos cada ≈ 25 s y ningún 524 (`cumple: true`). Si llegan en bloque: la regla del paso J de `deploy/railway/README.md` (la crea Calvin) y se repite |
| 2 · corte de 15 min de Railway | La misma línea sin escrituras hasta que se cierra sola | se cierra entre 480 y 720 s (`vida_s`) sin fallo; nunca la corta el proxy |
| 5 · pérdida de la escucha | Matar la escucha de un worker con escrituras en curso | **No se corre desde aquí**: necesita `pg_terminate_backend` en la base de staging, que `scripts/railway.py` no toca. Queda medido en local (`--matar-escucha-en`, `docs/plan/perf/2026-11-30-latido-con-version.md`); en staging, sólo si Calvin da acceso a la base |
| 6b · abuso | 50 aperturas seguidas del mismo comensal | la cuarta y siguientes cierran la más antigua con `fin` (`reemplazada`); con varios comensales de la misma IP, 429 `DEMASIADAS_LINEAS` al pasar 300; las demás líneas siguen |
| 6c · drenado | 30 líneas abiertas mientras se redespliega `api` | las líneas terminan en orden (`cierres.ordenados`) y reconectan; `cortadas` y `errores` en 0 o casi |

La medición local de la decisión 4.2 (latido con versión) se repite con `lineas.mjs --variante a|b` contra una API local (cabecera del archivo); no contra staging.

## Cabecera del borde en staging (T-2.8)

La corre la **maestra** cuando Calvin haya creado el secreto (`deploy/railway/README.md` paso K; `scripts/railway.py estado` sin el aviso `api: falta SECRETO_DEL_BORDE`) y T-2.8 esté desplegada en staging, desde la sesión y nunca contra producción: `pruebas/carga/local/borde/borde.mjs` (Node 22, sin dependencias) sólo acepta `staging.carta.cooking`, `127.0.0.1` y `localhost`, y para entrar directo sólo un `--conectar` con forma `<x>.up.railway.app` (el CNAME de staging que da Railway en **Settings → Networking** de `api`), al que manda el `Host` y el SNI de staging. Contra staging el guion **se niega** si `SECRETO_DEL_BORDE` está en su entorno: la cabecera la pone Cloudflare, nunca el guion. Antes de medir pide `/health` por el borde: si la respuesta trae `X-Carta-Borde`, la regla de Cloudflare es de **respuesta** (el secreto está expuesto) y sale con 1 sin imprimir el valor; hay que rehacerla como *Request Header Transform* con valores nuevos (guía, paso K.4). Además exige la comprobación **positiva** (ronda 3 de T-2.8): por el borde, `/health` debe decir `"borde": "vigente"` (o `"nuevo"` con `--esperar nuevo`, en plena rotación) y, con `--conectar`, `null`; si no, sale con 1 (regla ausente o valor mal tecleado: todos los comensales caerían en el cubo «directo»). `--prueba regla` hace sólo esa comprobación, sin carga. Los códigos de mesa van en un archivo fuera del repositorio (`$CODIGOS`).

```bash
cd pruebas/carga/local/borde
node borde.mjs --base https://staging.carta.cooking --prueba directo --conectar <x>.up.railway.app --workers 2
node borde.mjs --base https://staging.carta.cooking --prueba borde --codigos $CODIGOS --comensales 52 --duracion 60
```

| Prueba | Qué hace | Pasa si (`cumple: true`) |
|---|---|---|
| `directo` | 1400 peticiones sin cookie a `/api/v1/p/menu/no-existe` sin Cloudflare, rotando `X-Forwarded-For`, `CF-Connecting-IP` y valores inventados de `X-Carta-Borde` (la prueba del 11 de noviembre) | aparece el 429 de la app antes de la 600 × `WORKERS` + 1 (1201 con dos workers) |
| `borde` | 52 comensales detrás de una IP, a través de Cloudflare: entran, piden el menú y su estado cada 3 s | ninguno recibe 429 |

En local, contra `uvicorn --workers 2` arrancado con `SECRETO_DEL_BORDE` en su entorno, el guion lee la misma variable del suyo para simular a Cloudflare (`--base http://localhost:8000`, sin `--conectar`; por `127.0.0.1` todo es 404 porque la API reconoce la dirección por el `Host`, ADR-023); medido el 30 de noviembre: primer 429 en la 601 y 52 comensales sin ninguno. Las mediciones locales de `medir.mjs` y `lineas.mjs` varían la IP con `X-Forwarded-For`: corren con la API **sin** `SECRETO_DEL_BORDE` (uvicorn toma esa IP como el par de la conexión). Resultado de staging en `docs/plan/perf/AAAA-MM-DD-borde-staging.md` con el commit desplegado.
