# Despliegue de Carta (T-0.7, 05_Operacion §2–§3, ADR-015)

> **¿Producción perdió la base, o los datos están mal?** No borres nada y ve directo a [§8.1](#81-qué-pasó-empieza-aquí).

Una sola imagen (el `Dockerfile` de la raíz) sirve la API y la PWA. El destino de la v1 es **Railway**; Cloudflare va delante y R2 guarda fotos y respaldos.

| Carpeta | Qué es |
|---|---|
| [`railway/`](railway/README.md) | **Montaje inicial en Railway, clic por clic** (environments, servicios, variables, dominios). Se hace una vez. |
| [`respaldo/`](respaldo/README.md) | Imagen del respaldo diario (`pg_dump` → `age` → R2). Restaurarlo: §7 y [`../scripts/restaurar.sh`](../scripts/restaurar.sh). Volver a poner producción en marcha con él: §8. |
| [`recuperacion/`](recuperacion/) | Lecturas para el día de una recuperación (§8): qué se perdió y cómo estaba una carta. Sólo leen. |
| [`vps/`](vps/README.md) | Variante de VM con Docker Compose y Caddy (anexo, ADR-012). Usa la imagen de GHCR que publica `deploy.yml`. |
| [`etapa2-gcp/`](etapa2-gcp/README.md) | Terraform de Cloud Run para la etapa 2. No se usa en la v1. |
| `uvicorn_log.json` | Registro JSON del supervisor de uvicorn (lo copia la imagen). |
| [`../scripts/railway.py`](../scripts/railway.py) | Operación de **staging** desde una sesión, por la API de Railway (§6, skill `/railway`). |

Cómo llega el código a cada ambiente:

| Ambiente | Cómo se despliega | Quién lo dispara |
|---|---|---|
| `staging` → `https://staging.carta.cooking` | Railway construye solo cada push a la rama elegida en el panel (`master`) y espera a que el CI pase (**Wait for CI**) | un push |
| `produccion` → `https://carta.cooking` | `.github/workflows/deploy.yml`: `railway up` del código de la etiqueta, prueba de humo, y la imagen a GHCR | una etiqueta `v*` |

**Cabecera secreta del borde (T-2.8).** En los dos, la API exige `SECRETO_DEL_BORDE` (sellada en `api`, una distinta por environment) y Cloudflare añade `X-Carta-Borde` con ese valor a cada petición: sólo así la API cree en `CF-Connecting-IP` para el límite por IP, el tope de entradas por red y la huella de la red de los aparatos del personal (la analítica ya no la lee desde T-4.28). Sin la variable el despliegue no arranca; sin la regla de Cloudflare todos los comensales comparten un único cubo de 600 peticiones por minuto. Clic a clic, cómo generar el valor sin verlo y cómo comprobarlo: [`railway/README.md`](railway/README.md) paso K. Antes de fusionar a `master` o de publicar una versión que la incluya por primera vez, comprueba que el environment ya la tiene.

En los dos, Railway corre antes el comando previo `uv run python scripts/predespliegue.py` (`alembic upgrade head`, salvo en un rollback con la base por delante del código: avisa y no migra) y sólo manda tráfico a la versión nueva cuando `/health` responde. Si la migración falla, la versión anterior sigue sirviendo.

---

## 1. Primer montaje (una vez)

Es 05 §2, en orden. El detalle de cada clic está en [`railway/README.md`](railway/README.md).

1. Cuenta de Railway con 2FA y tarjeta, proyecto `carta` *(hecho el 6 de noviembre)*.
2. Environments `staging` y `produccion` (guía, paso A).
3. En cada uno: `Postgres` desde la plantilla con volumen (paso B); `api` con *Pre-deploy Command* `uv run python scripts/predespliegue.py`, *Healthcheck Path* `/health` y *Restart Policy* «On Failure» (paso C; en `produccion` es el mismo servicio, sin fuente conectada, paso E); `respaldo` desde `/deploy/respaldo` con *Wait for CI*, *Watch Paths* `/deploy/respaldo/**` y *Cron Schedule* `0 4 * * *` (paso D).
4. Variables de `api` y `respaldo` por environment (pasos C, D y E; los valores exactos están ahí).
5. `RAILWAY_TOKEN` = *project token* del environment `produccion` de Railway, guardado como secreto del **Environment `produccion`** de GitHub (sólo etiquetas `v*` y `master`), no del repositorio (paso F).
6. Dominios propios en Railway y registros `CNAME` + `TXT` en Cloudflare (paso G; Cloudflare lo opera la sesión maestra).
7. Comprobar: `curl -sf https://staging.carta.cooking/health` y, desde el teléfono, `/health`, `/ready` y `/` (paso I).

## 2. Desplegar a staging

1. Integra el cambio en la rama que sigue staging (`master`) y haz push.
2. El CI (`.github/workflows/ci.yml`) corre sobre ese commit. Con **Wait for CI** activado, Railway espera; si el CI falla, no despliega.
3. Railway construye la imagen, corre `uv run python scripts/predespliegue.py` y espera a `/health`. Míralo en Railway → **staging** → **api** → **Deployments**.
4. Comprueba:

   ```bash
   curl -sf https://staging.carta.cooking/health
   curl -sf https://staging.carta.cooking/ready
   curl -sI https://staging.carta.cooking/ | grep -i content-security-policy
   ```

   `/ready` trae `"escucha": "ok"` cuando el worker que contestó recibe los avisos de la base (T-3.20); si la escucha lleva más de 15 s caída responde 503 `ESCUCHA_DETENIDA`.

**Líneas de avisos abiertas durante un despliegue (ADR-018, T-3.20).** El contenedor viejo recibe `SIGTERM`; uvicorn (`--timeout-graceful-shutdown 3` en el `Dockerfile`) deja de aceptar conexiones y a los 3 s cierra en orden las líneas que sigan abiertas; el teléfono reconecta solo (`retry: 3000`) contra la versión nueva. Para que Railway no lo corte antes, `api` lleva `RAILWAY_DEPLOYMENT_DRAINING_SECONDS=5` (guía de Railway, paso C.4; por defecto Railway da 0 s). Si en staging el `cambio` llega en bloque a través de Cloudflare, la regla del paso J de la guía.

## 3. Desplegar a producción (versión `vX.Y.Z`, con aprobación de Calvin)

Producción se publica por versión y **siempre con un humano en medio**: el trabajo `produccion` de `deploy.yml` usa el Environment `produccion` de GitHub, que tiene a Calvin como *required reviewer* (guía de Railway, paso F.6). GitHub detiene el despliegue hasta que él pulsa **Approve and deploy**, desde el teléfono si quiere. Lo demás lo hace el workflow **Publicar versión** (`.github/workflows/publicar.yml`).

1. Comprueba que lo que vas a publicar está en `master`, con su CI en verde, y que **staging funciona con ese mismo commit** (staging se despliega solo con cada push a `master`): es ahí donde Calvin valida que se cumplió lo prometido.
2. Lanza **Publicar versión** con la versión siguiente (`v0.0.2`, `v0.1.0`…). **Camino normal:** la sesión maestra abre un PR que cambia el archivo `VERSION` de la raíz (sólo esa línea) cuando Calvin le dice la versión; al fusionarlo en `master`, el workflow corre solo (dispara con `push` a `master` cuando cambia `VERSION`). Fusionar ese PR es la primera validación de Calvin. **Camino manual:** GitHub → **Actions** → **Publicar versión** → **Run workflow** → `version` (la API de GitHub con la que trabaja la sesión no puede lanzar workflows: responde 403). El workflow: comprueba la forma `vX.Y.Z` y que la etiqueta no exista; **espera hasta 20 min** a que `ci.yml` termine en verde en la punta de `master` (si falla, no publica); crea la etiqueta sobre `master`; publica la **Release** con notas generadas a partir de los PRs; y lanza **Despliegue a producción** con esa etiqueta.
3. GitHub avisa a Calvin (notificación y correo): **Actions** → la corrida de **Despliegue a producción** → **Review deployments** → marcar `produccion` → **Approve and deploy**. Hasta entonces nada toca producción; si rechaza, la corrida termina sin desplegar y la etiqueta queda publicada sin uso (se puede volver a lanzar después con **Run workflow** de `deploy.yml`).
4. Tras la aprobación, `deploy.yml` corre:
   1. `verificar`: la etiqueta tiene forma `vX.Y.Z`, su commit está en `master` y `ci.yml` pasó en ese commit.
   2. `produccion`: instala la CLI de Railway fijada y verificada por SHA-256 y corre `railway up --environment produccion --service api`, que espera a que el despliegue quede activo.
   3. `humo`: la prueba de humo contra `https://carta.cooking` (`/health`, `/ready`, la PWA, CSP y HSTS).
   4. `publicar`: la imagen en `ghcr.io/klvinlopez/carta:<etiqueta>` y `:latest` (y `carta-respaldo`), para la variante de VM.
5. Si `produccion` sale en rojo, la versión anterior sigue sirviendo (Railway no cambia el tráfico sin `/health`): lee el log del paso que falló. Si sólo `humo` sale en rojo, producción **no** falló: suele ser DNS o certificado. Comprueba `https://carta.cooking/health` y, cuando responda, **Re-run failed jobs** (repite sólo el humo).
6. Una publicación a la vez: `publicar.yml` y `deploy.yml` tienen cada uno su grupo de concurrencia; espera a que termine la anterior.
7. Si la versión trae una migración, no apruebes el despliegue entre las 03:50 y las 04:20 UTC, cuando corre el respaldo (`0 4 * * *`). `pg_dump` sostiene candados de lectura sobre todas las tablas mientras vuelca, y la migración espera hasta su `lock_timeout` de 10 s (`migrations/env.py`). Mientras espera, se forman en cola detrás de ella las lecturas de `restaurante`, por donde pasan `entrar`, el estado de la mesa y el menú. Después falla limpia y la base se queda donde estaba, así que hay que lanzar el despliegue otra vez. Lo midió la lente adversarial de T-3.0 el 24 de noviembre de 2026, en una base local con una transacción abierta sobre `restaurante`: la migración falló a los 10.8 s y una lectura simple esperó 8.6 s. Sin esa espera, la `0004` tardó 3.1 s con 322,500 sesiones.

**Camino manual** (si GitHub Actions no está disponible): `git tag v0.0.2 origin/master && git push origin v0.0.2` desde una terminal con permiso de escritura, o GitHub → **Releases** → **Draft a new release** → **Choose a tag** → `v0.0.2` → *Target* `master` → **Publish release**. El `push` de la etiqueta dispara `deploy.yml` igual, y el despliegue espera la misma aprobación.

## 4. Rollback

Lo más rápido (un clic, menos de un minuto, también desde el teléfono):

1. Railway → environment **produccion** (o **staging**) → servicio **api** → **Deployments**.
2. **Antes de pulsar nada:** este botón también regresa las **variables** de ese día. Si desde entonces rotaste un secreto o cambiaste de base de datos (§8.7), no lo uses: ve a «Desde GitHub», abajo.
   En el despliegue anterior que funcionaba, menú **⋮** → **Rollback** → confirma. Railway vuelve a poner esa imagen **y sus variables**.
3. Después abre **Variables** y compáralas con tu bitácora. Si entre las dos versiones rotaste un secreto (`SECRET_KEY`, token de R2), el Rollback **reactiva el viejo**: en ese caso no uses este botón, usa el rollback por etiqueta (abajo), que no toca variables.
4. El botón **Rollback** desaparece para despliegues más antiguos que la retención de imágenes del plan de Railway: entonces el único camino es la etiqueta.

Desde GitHub (redespliega el código de una etiqueta anterior; no toca variables):

1. GitHub → **Actions** → **Despliegue a producción** → **Run workflow** (`workflow_dispatch`). Este botón sólo aparece cuando `deploy.yml` está en `master` (la rama predeterminada): antes de la primera integración no hay rollback por etiqueta.
2. En `etiqueta` escribe la versión anterior (p. ej. `v0.0.1`; es la segunda de la lista en GitHub → **Releases**) → **Run workflow**. Mueve también `latest` en GHCR a esa versión.
3. Abre la corrida que aparece → **Review deployments** → marca `produccion` → **Approve and deploy**: sin tu aprobación se queda esperando. Terminó cuando todos los trabajos están en verde. Si volviste a `v0.1.0`, haz ahora «Rollback a `v0.1.0`», abajo: hasta entonces algunas mesas dicen «mesa cerrada», y no es que los datos estén mal. Si venías de §8.3, regresa ahí.

> `railway redeploy` **no** es un rollback: vuelve a desplegar el **último** despliegue tal cual (sirve para aplicar variables nuevas o reiniciar algo caído). Para volver atrás usa **Rollback** o la etiqueta anterior.

**Si un service worker se porta mal en producción** (T-2.7: el comensal sigue viendo una versión rota aunque recargue): un rollback de la imagen no basta, porque el worker ya instalado en los teléfonos no se reemplaza hasta que llegue uno nuevo. Despliega con `VITE_SW_APAGADO=1` en la construcción del frontend (`VITE_SW_APAGADO=1 npm --prefix frontend run build` en local; en Railway, como variable de construcción del servicio **api**): `sw.js` pasa a ser un worker de apagado de 608 bytes que se da de baja, vacía todas las cachés y se activa de inmediato (`skipWaiting`), y la página deja de registrar uno nuevo. Probado en Chromium: con un worker normal instalado, una sola carga con el build de apagado deja 0 registros y 0 cachés, y la siguiente tampoco los vuelve a crear. `sw.js` se sirve `no-cache`, así que llega en la siguiente visita a quien vuelve. Para volver al worker normal, quita la variable y despliega. El `Dockerfile` declara `ARG VITE_SW_APAGADO` junto a los de Firebase: en Railway basta con añadir `VITE_SW_APAGADO=1` en **Variables** del servicio **api** y desplegar (Railway pasa las variables del servicio como argumentos de construcción); a mano, `docker build --build-arg VITE_SW_APAGADO=1 …`.

**Solicitudes `muchas_entradas` (T-4.13, migración `0009`).** Desde T-4.22 `entrar` ya no crea solicitudes (pasado el tope responde 409 `LLAVE_NECESARIA`); las filas que existan se quedan en la tabla y T-4.26 no migra, así que esto sólo aplica mientras haya solicitudes **vivas** con ese motivo (las que dejó una versión de T-4.13 a T-4.21 vencen a los 10 min). Si vuelves a una versión de código entre la `0004` y la `0008` con solicitudes de entrada vivas con el motivo `muchas_entradas`, esa versión no conoce el motivo: `GET /p/solicitud` y la lista del personal responden 500 hasta que vencen (10 min). Un rollback de imagen no baja la base. La salida es esperar 10 min o pasarlas a `entrada_cerrada` con el mismo `UPDATE` del `downgrade()` de la `0009`: `UPDATE solicitud_entrada SET motivo = 'entrada_cerrada' WHERE motivo = 'muchas_entradas';`. `v0.1.0` no tiene esa tabla y no se ve afectada.

**Recarga las pantallas del personal y del panel (T-4.31).** Si vuelves a una versión anterior a T-4.31, las pantallas de `/staff` y de `/admin/pedidos` que ya estaban abiertas siguen con el código nuevo y mandan el total que se vio (`total_visto_centavos`), un campo que esa versión rechaza con 422: **nadie puede validar un pago desde ellas** y repetir falla siempre. La pantalla lo dice («Cierra la app, vuelve a abrirla…»), pero avisa tú al restaurante: que cierren la app del personal en cada teléfono y tableta y la vuelvan a abrir, y que el dueño recargue su panel. No se pierde nada: la cuenta sigue «cuenta cerrada» hasta que alguien la valide.
**La analítica tras un Rollback (T-4.28).** Desde T-4.28 el teléfono manda un `lote_id` en cada lote de `POST /p/eventos`. Una versión anterior a T-4.28 no conoce ese campo y responde 422 (su esquema prohíbe campos de más), así que una pestaña que ya tenía el JS nuevo deja de contar su analítica hasta que el comensal recargue la página. El menú y la orden no se ven afectados: el teléfono descarta en silencio cualquier fallo de la analítica.

Las migraciones son compatibles hacia atrás (expandir → usar → contraer, 05 §3): la imagen anterior funciona con el esquema nuevo, así que un rollback nunca baja la base. Y el comando previo `uv run python scripts/predespliegue.py` lo permite: si la base tiene una migración que la versión anterior no conoce, avisa en el log («la base va por delante del código») y no migra, en vez de fallar como haría `alembic upgrade head` a secas.

### Rollback a `v0.1.0`: un paso más, obligatorio, después del rollback (T-3.22)

**Por qué.** El **esquema** de la Fase 3 (migración `0004`) es compatible con `v0.1.0`, pero algunas **filas** no: una mesa con la cuenta cerrada o pagada, o un comensal que salió de la mesa. Con una de esas filas, `v0.1.0` deja la mesa en «mesa cerrada» y no la vuelve a abrir. Calvin decidió el 6 de diciembre conservar el rollback a `v0.1.0` con un paso previo: el archivo [`deploy/rollback/v0.1.0.sql`](rollback/v0.1.0.sql) devuelve esas filas a estados que `v0.1.0` conoce: una mesa con la cuenta cerrada vuelve a `activa`, una mesa pagada se cierra como en «mesa limpia» y cada comensal vuelve a `activo`. No baja la base, no borra ninguna fila y se puede correr las veces que haga falta.

**Orden: primero el rollback, después el SQL.** `v0.1.0` nunca escribe esos estados, así que, con `v0.1.0` ya sirviendo, nada vuelve a crearlos después del SQL. Si lo corrieras antes, la versión nueva podría cerrar otra cuenta entre el SQL y el rollback. Mientras tanto (los minutos entre los dos pasos) una mesa afectada responde «mesa cerrada» a quien escanee, sin escribir nada: no se pierde ninguna comanda.

1. **Haz el rollback** como arriba (botón **Rollback** o `deploy.yml` con `v0.1.0`) y espera a que el despliegue de `v0.1.0` quede **Active** en **Deployments**.
2. **Copia el SQL.** En GitHub abre el repositorio → rama `master` → carpeta `deploy/rollback` → archivo `v0.1.0.sql` → botón **Raw** (o el icono **Copy raw file**). Selecciona todo (Ctrl+A en Windows, ⌘A en Mac) y copia. Es una sola sentencia; los renglones que empiezan con `--` son comentarios y se pegan también.
3. **Pégalo en la base de producción.** Railway → proyecto `carta` → selector del environment **produccion** (comprueba que no dice `staging`) → tarjeta **Postgres** (no `api`) → pestaña **Data** → **Query** (editor de SQL). Pega (Ctrl+V / ⌘V) y pulsa **Run**.
   - Si la pestaña **Data** no muestra el editor de SQL: Railway lo pone detrás de una opción de la cuenta (**Account Settings → Feature Flags → Raw SQL Query Tab**, según [su foro](https://station.railway.com/questions/unable-to-locate-sql-editor-in-railway-p-79cff8ee), consultado el 6 de diciembre de 2026). La alternativa es la CLI de Railway en tu computadora: `railway link` (proyecto `carta`, environment `produccion`), después `railway connect Postgres`, que abre `psql`; pega el archivo y pulsa Enter.
4. **Lee el resumen.** Sale una sola fila, sólo con números (ningún dato de comensales):

   | Columna | Qué significa | Qué hacer |
   |---|---|---|
   | `sesiones_reabiertas` | mesas con la cuenta cerrada que volvieron a abrirse | avisa al restaurante del efecto de abajo |
   | `mesas_pagadas_cerradas` | mesas **pagadas** (todos habían pagado y faltaba «mesa limpia») que este paso cerró, como «mesa limpia» | nada; quien siga sentado ve «mesa cerrada» si vuelve a tocar algo, y quien escanee abre una mesa nueva |
   | `comensales_a_activo` | comensales que vuelven a contar como «en la mesa» | nada; quien ya se fue vuelve a salir en la lista de su mesa |
   | `mesas_que_v010_vera_llenas` | mesas con 12 o más comensales contando a los que ya se fueron | `v0.1.0` no deja entrar a nadie nuevo en esas mesas hasta que se cierren solas (3 h sin actividad); avisa al restaurante |
   | `platillos_cancelados_que_v010_cuenta` | platillos que el personal canceló en una mesa abierta | `v0.1.0` no conoce la cancelación y los vuelve a mostrar en la orden; avisa al restaurante |

   El efecto de las mesas reabiertas:
   - **Una mesa con más de 3 h sin actividad se cierra sola** en la siguiente pasada del cierre de `v0.1.0`, como mucho a los 5 min (como la versión nueva ya no cierra ninguna mesa por reloj, en esa primera pasada se cierran **todas** las mesas que el personal haya dejado abiertas más de 3 h, no sólo las reabiertas por el SQL) (`INACTIVIDAD_MAXIMA = 3 h` e `INTERVALO_CIERRE_SEGUNDOS = 300` en `app/services/sesion.py` de la etiqueta `v0.1.0`). Quien siga sentado ve «mesa cerrada» y, al volver a escanear, entra a una mesa nueva: las comandas ya enviadas no se pierden; lo que se estaba armando sí.
   - **Las mesas pagadas ya no siguen vivas.** El paso las cierra como «mesa limpia»: quien siga sentado en una mesa ya pagada ve «mesa cerrada» si vuelve a tocar algo, y al escanear abre una mesa nueva, sin nada del grupo anterior. (El SQL no mueve la hora de la última actividad a propósito: así las mesas reabiertas que ya se vaciaron se cierran solas cuanto antes.)

   Si el editor muestra un error, no se aplicó nada (es una sola transacción): copia el mensaje y pásalo a la maestra.
5. **Córrelo otra vez** (pulsa **Run** de nuevo). `sesiones_reabiertas`, `mesas_pagadas_cerradas` y `comensales_a_activo` deben salir en **0**: eso confirma que ya no queda ninguna fila que `v0.1.0` no entienda.
6. **Comprueba que `v0.1.0` atiende.** Desde el teléfono escanea el QR de una mesa **vacía**: debe abrir el menú. Esto comprueba el rollback, no el SQL, porque una mesa vacía también abría antes del paso 3. Lo que comprueba el SQL es el paso 5: con los dos ceros ya no queda ninguna fila que `v0.1.0` no entienda, y la prueba del repositorio comprueba que con eso `v0.1.0` vuelve a entrar a esas mesas. Si además quieres ver una de las mesas reabiertas, avisa antes al restaurante. Escanear una mesa con gente crea un comensal de verdad, que cuenta para el tope de 12.

Si un día vuelves a subir la versión nueva, las mesas siguen como las dejó este paso. Las reabiertas siguen abiertas, y cada comensal que tenía la cuenta cerrada o pagada en ellas vuelve a pedir, como si el personal hubiera reabierto su cuenta: el SQL vacía esas marcas de la cuenta y de la mesa, y la historia de cada paso, con su hora y quién lo hizo, sigue en `marca_ciclo`. En las mesas que ya terminaron (las cerradas y las pagadas que este paso cerró) cada comensal conserva sus marcas de cierre y de pago: son historial. El personal vuelve a cerrar y a validar esas cuentas. La versión nueva deja volver a entrar a sus comensales y a gente nueva, y ellos pueden pedir y mandar su ronda (la prueba lo comprueba con la entrada, un platillo agregado y una comanda). Quien había salido de la mesa vuelve a contar como «en la mesa» y la primera ronda lo espera. Lo resuelve el personal: manda la ronda (T-3.23) o lo quita de la mesa (T-3.11). `v0.2.0` todavía no trae esas pantallas, así que con esa versión esa mesa no puede mandar su primera ronda desde los teléfonos. Cada tarea que escriba un estado nuevo amplía el archivo y su prueba, `tests/integration/test_rollback_v010.py`, que lee de las migraciones qué estados admite `v0.1.0`, corre el SQL dos veces y entra a la mesa con el código de hoy y con el de la etiqueta `v0.1.0`.

## 5. Variante de VM (GHCR)

`deploy/vps/docker-compose.yml` arranca de `ghcr.io/klvinlopez/carta:${IMAGEN_TAG}`, que publica el trabajo `publicar` en cada etiqueta. Los paquetes de GHCR nacen **privados**: para que la VM los baje sin credenciales, GitHub → perfil → **Packages** → `carta` (y `carta-respaldo`) → **Package settings** → **Change visibility** → *Public*; o en la VM `docker login ghcr.io` con un token de sólo lectura. Si la imagen no está, `docker compose up --build` la construye desde el repositorio clonado.

La imagen de GHCR se construye en GitHub Actions **sin** la configuración web de Firebase (los `ARG` `VITE_FIREBASE_*` del `Dockerfile`), así que su panel del operador dice «acceso sin configurar». Para la VM, construye la imagen con esos valores: `docker build --build-arg VITE_FIREBASE_API_KEY=… --build-arg VITE_FIREBASE_AUTH_DOMAIN=… --build-arg VITE_FIREBASE_PROJECT_ID=… --build-arg VITE_FIREBASE_APP_ID=… -t carta .`, o añádelos como *variables* (no secretos) del repositorio y pásalos en el `docker build` de `deploy.yml`. En Railway no hace falta: las variables del servicio llegan al `Dockerfile` como *build args*.

## 6. Operar staging desde una sesión (T-0.9)

La sesión maestra mira y opera el environment **staging** sin abrir el panel, con `scripts/railway.py` (skill `/railway`) sobre la API GraphQL pública de Railway, `https://backboard.railway.com/graphql/v2`:

```bash
uv run python scripts/railway.py estado                  # servicios, rama que siguen, último despliegue, avisos
uv run python scripts/railway.py despliegues api -n 10   # historial: id, estado, rama, commit
uv run python scripts/railway.py logs api                # logs de ejecución del último despliegue
uv run python scripts/railway.py logs api --tipo construccion --despliegue <id>
uv run python scripts/railway.py variables api           # sólo se ve el valor de las no secretas
uv run python scripts/railway.py variable api WORKERS 2 --esperar   # corrige una variable al valor de la guía
uv run python scripts/railway.py redesplegar api --esperar
uv run python scripts/railway.py esperar api             # tras un merge a master, hasta SUCCESS o fallo
uv run python scripts/railway.py dominios api
```

**La credencial.** Un *project token* de Railway limitado al environment `staging` (guía de Railway, paso F.7). En las sesiones en la nube vive como *network secret* del entorno «Carta» para el host `backboard.railway.com`: el proxy de la sesión lo añade a cada petición en la cabecera `Project-Access-Token` y ni el script ni el chat lo ven. Se pide con el formulario seguro de credenciales de la sesión; nunca se pega en un chat ni se guarda en el repositorio. Fuera de la nube, el script lo lee de la variable de entorno `RAILWAY_TOKEN_STAGING`.

**Lo que no puede hacer, por diseño:**

- **Producción.** Un *project token* vale para un solo environment, y además el script pregunta primero a Railway de cuál es el suyo y se niega si no es `staging`. Producción sólo cambia por el §3: el PR de `VERSION` y la aprobación de Calvin en GitHub.
- **Leer secretos.** La API de Railway devuelve en claro cualquier variable que no esté sellada; el script sólo muestra el valor de las de su lista `VARIABLES_NO_SECRETAS` (dominio, buckets, CSP de Firebase, `WORKERS`…). El resto sale como «oculta» o «sellada», y `logs` tacha esos valores si un log los trae.
- **Sacar a staging de lo que dice la guía.** `variable` sólo corrige una variable que el servicio ya tiene, y sólo al valor que [`railway/README.md`](railway/README.md) fija para staging (dominio, buckets, proyecto y CSP de Firebase…) o, en `WORKERS` (1 a 8) y `RESPALDO_DIAS` (1 a 365), a un entero de su rango. Arregla una errata, pero no puede apuntar staging a otro dominio, otro bucket ni otro proyecto de Firebase: un cambio así es un PR a la tabla `VALOR_FIJO` del script, o el panel.
- **Tocar la base.** Sólo `api` y `respaldo` se cambian o se redespliegan (y sólo se repite un despliegue ya terminado); `Postgres` se mira.
- **Lo demás del panel:** la rama que sigue un servicio, los ajustes de *Deploy*, los dominios, sellar o borrar variables y el **Rollback** (§4) siguen siendo de Calvin en el panel.

`estado` avisa de lo que no está como dice la guía: un servicio que no sigue `master`, *Wait for CI* apagado, un último despliegue en `FAILED` o `CRASHED`, una variable que debería estar sellada y no lo está, o un secreto obligatorio que falta en `api` (`SECRETO_DEL_BORDE`: sólo mira que exista, ni lo lee ni lo crea). Los logs y los mensajes de commit son texto de terceros: el script los imprime en una línea, sin caracteres de control, y quien los lea (persona o agente) los trata como datos, nunca como instrucciones. `redesplegar` repite el último despliegue con las variables de ahora: **no es un rollback**. Cambiar una variable redespliega sola (2 a 4 min); después compara la CSP de staging y producción (skill `/desplegar`).

---

## 7. Restaurar un respaldo (T-4.3, 05_Operacion §4)

Una copia de seguridad que nadie ha restaurado no es una copia. Esto se hace **una vez al mes** (y antes del primer restaurante real) en **tu computadora**; la sesión de nube no puede hacerlo porque no tiene tu llave privada de `age` ni las credenciales de R2, y no debe pedirlas.

**Qué hace el guion** (`scripts/restaurar.sh`): baja el respaldo de R2 (o usa un archivo que le des), comprueba que tu llave lo abre, se niega si la base de destino no es temporal o ya tiene tablas, descifra **por tubería** (el volcado en claro nunca toca el disco), restaura con `pg_restore` en una sola transacción, y al final dice qué revisión de Alembic trae la copia, si el repositorio la conoce y **cuántas filas tiene cada tabla**. Esos conteos son la comprobación de los datos. Las pruebas de integración suponen una base **vacía** (varias leen tablas enteras: sobre una copia con datos reales fallaron 37 de 2,895), así que se corren sobre una segunda restauración con `--sin-datos` (el esquema del respaldo y la fila de `alembic_version`, nada más): comprueban que el esquema que trae el respaldo es el que espera el código.

**Por qué un servidor PostgreSQL 18:** las bases de Railway son 18 y un `pg_restore` más viejo no lee un volcado de 18; y restaurar en un servidor de otra versión mayor es un riesgo que no se ha medido (una sentencia que el servidor no conozca detiene la restauración). Por eso el servidor temporal es `postgres:18` y el cliente es el de la imagen `carta-respaldo` (que trae `pg_restore` 18, `age`, `rclone` y `psql`).

Cada paso trae la variante de **Windows** (PowerShell, el de Windows 10 y 11 o el 7) y la de **Mac o Linux** (Terminal). Usa la de tu computadora. Las órdenes de `docker` son las mismas; cambian las rutas, el acento grave de PowerShell (`` ` ``: en un teclado en español es la tecla junto a la «P»; se pulsa y luego la barra espaciadora) en lugar de la diagonal inversa `\`, y cómo se escribe la fecha.

### Una sola vez

> **¿Vienes de §8 con producción caída?** Haz sólo los pasos 1 a 5 y regresa a §8.6. Los pasos 6 a 11 son el simulacro mensual y aquí no hacen falta.

1. **Docker Desktop.** Descárgalo de <https://www.docker.com/products/docker-desktop/>.
   - **Windows:** ejecuta el instalador y deja marcada la casilla **Use WSL 2 instead of Hyper-V**; si pide reiniciar, reinicia. Ábrelo y espera a que abajo a la izquierda diga **Engine running**. En PowerShell, `docker version` debe mostrar un *Client* y un *Server*. Si pide actualizar WSL, corre `wsl --update` en PowerShell y ábrelo de nuevo; si pide iniciar sesión, puedes saltártelo; si dice que la virtualización está apagada, se enciende en el BIOS: con prisa, usa otra computadora.
   - **Mac / Linux:** instálalo, ábrelo y espera a **Engine running**; `docker version` igual.
2. **Un clon del repositorio sólo para restaurar** (no uses el que tienes para trabajar). En Windows, Git hace por omisión el *checkout* con finales de línea de Windows (CRLF) y los guiones de shell **no corren** con ellos: `restaurar.sh` lo detecta y se niega con un aviso que apunta aquí. Por eso se clona con `core.autocrlf=false` (las etiquetas, como `v0.1.0`, que una prueba necesita, vienen con el clon). Hace falta **Git**: si la terminal no reconoce `git`, instálalo desde <https://git-scm.com/downloads> con todo por omisión, **cierra la terminal y ábrela otra vez**.
   - **Windows (PowerShell):** `git clone -c core.autocrlf=false https://github.com/KlvinLopez/carta.git "$env:USERPROFILE\carta-restaurar"`
   - **Mac / Linux:** `git clone -c core.autocrlf=false https://github.com/KlvinLopez/carta.git ~/carta-restaurar`

   **Con prisa y sin Git:** en GitHub, repositorio **carta** → **Code** → **Download ZIP** (unos 100 MB), descomprímelo en tu carpeta personal y renombra la carpeta a `carta-restaurar`. Dentro debe quedar directamente `scripts`, no otra carpeta. Sirve para restaurar (comprobado el 22 de diciembre de 2026: trae los finales de línea correctos); no sirve para el paso 9, y para ponerlo al día se baja otra vez.

   Si ya lo tenías y el guion se niega por los finales de línea, borra esa carpeta y clona otra vez. En cada restauración posterior basta `git -C <la carpeta> pull`. (Si el repositorio pasa a ser privado, Git te pide entrar con tu cuenta de GitHub.)
3. **Un token de R2 de sólo lectura.** Cloudflare → **R2 Object Storage** → **Manage API tokens** → **Create API token** → permiso **Object Read only** → *Specify bucket(s)*: marca los dos, `carta-privado-staging` y `carta-privado-produccion` → **Create**. Copia el *Access Key ID*, el *Secret Access Key* y el endpoint (`https://<ACCOUNT_ID>.r2.cloudflarestorage.com`). No uses el token del servicio `respaldo`: ése puede escribir y borrar.
4. **Un archivo con esos valores, fuera del repositorio:** `restaurar.env` en tu carpeta personal (Windows: `C:\Users\<tú>\restaurar.env`; Mac: `~/restaurar.env`), sin comillas, una variable por línea:

   ```text
   R2_ENDPOINT=https://<ACCOUNT_ID>.r2.cloudflarestorage.com
   R2_ACCESS_KEY_ID=<Access Key ID de sólo lectura>
   R2_SECRET_ACCESS_KEY=<Secret Access Key de sólo lectura>
   R2_BUCKET_PRIVADO=carta-privado-staging
   ```

   Para producción, otro archivo, `restaurar-produccion.env`, igual en todo menos en el bucket, que es `carta-privado-produccion`. Tenlo listo **antes** de necesitarlo: es el que pide §8.6.

   En Windows, ábrelo con el **Bloc de notas** → **Archivo → Guardar como…** → *Tipo*: **Todos los archivos**, nombre `restaurar.env`, *Codificación*: **UTF-8** (no «UTF-8 con BOM»). Que acabe con finales de línea de Windows no importa: el guion los quita. En Mac no uses TextEdit (guarda con formato): en la Terminal escribe `nano ~/restaurar.env`, pega las líneas, Control+O, Enter y Control+X.
5. **Tu llave privada de `age`** (la que guardaste en el gestor de contraseñas al crear el par con `age-keygen`: el archivo de texto con la llave secreta) en `llave-age.txt`, también en tu carpeta personal. En Windows, con el Bloc de notas como arriba; en Mac o Linux, con `nano ~/llave-age.txt` y después `chmod 600 ~/llave-age.txt`. Nunca dentro del repositorio ni pegada en un chat.

### Cada restauración

Abre la terminal **dentro del clon** (Windows: `cd "$env:USERPROFILE\carta-restaurar"`; Mac: `cd ~/carta-restaurar`) y ponle al día: `git pull`.

6. **Construye la imagen** (un minuto la primera vez): `docker build -t carta-respaldo deploy/respaldo`
7. **Levanta una base temporal PostgreSQL 18** en una red propia (la base no se publica a tu computadora: sólo la ven los contenedores de esa red):

   ```bash
   docker network create carta-restauracion
   docker run -d --name bd-restauracion --network carta-restauracion -e POSTGRES_PASSWORD=temporal postgres:18
   ```

   Es la misma orden en Windows y en Mac.
8. **Restaura el último respaldo de staging** (o cambia `ultimo` por una fecha `AAAA-MM-DD`). Se llama con `sh …` para no depender de permisos de ejecución en el montaje.
   - **Windows (PowerShell):**

     ```powershell
     $BASE = "carta_test_restauracion_" + (Get-Date -Format yyyyMMdd)
     docker run --rm --network carta-restauracion --env-file "$env:USERPROFILE\restaurar.env" `
       -e PGHOST=bd-restauracion -e PGUSER=postgres -e PGPASSWORD=temporal `
       -v "${PWD}:/repo:ro" -v "$env:USERPROFILE\llave-age.txt:/llave-age.txt:ro" carta-respaldo `
       sh /repo/scripts/restaurar.sh ultimo --entorno staging --llave /llave-age.txt --base $BASE --crear
     ```
   - **Mac / Linux:**

     ```bash
     BASE=carta_test_restauracion_$(date +%Y%m%d)
     docker run --rm --network carta-restauracion --env-file ~/restaurar.env \
       -e PGHOST=bd-restauracion -e PGUSER=postgres -e PGPASSWORD=temporal \
       -v "$PWD":/repo:ro -v ~/llave-age.txt:/llave-age.txt:ro carta-respaldo \
       sh /repo/scripts/restaurar.sh ultimo --entorno staging --llave /llave-age.txt --base "$BASE" --crear
     ```

   El nombre de la base lleva `test`: es lo que piden el guion y las pruebas. Debe terminar con «restaurar: listo en N s», la revisión de Alembic y la lista de tablas con su número de filas. **Apunta esa salida** (tiempo, revisión y conteos; las filas no se copian a ningún documento). Si dice «la llave no existe o no se puede leer» en Linux, es el permiso del archivo montado: `chmod 644 ~/llave-age.txt` mientras dura el paso y vuelve a `600` después.
9. **Restaura el esquema, sin datos, en una segunda base y corre las pruebas de integración ahí.** Las pruebas **no corren en tu computadora** (no tiene Python del proyecto, y varias usan señales de Linux): se corren dentro de un contenedor con Python 3.12 y `uv`, en la misma red, que instala las dependencias en un entorno fuera de tu carpeta. Tarda unos 12 minutos más lo que baje `uv`.
   - **Windows (PowerShell):**

     ```powershell
     $BASE2 = "carta_test_restauracion_esquema_" + (Get-Date -Format yyyyMMdd)
     docker run --rm --network carta-restauracion --env-file "$env:USERPROFILE\restaurar.env" `
       -e PGHOST=bd-restauracion -e PGUSER=postgres -e PGPASSWORD=temporal `
       -v "${PWD}:/repo:ro" -v "$env:USERPROFILE\llave-age.txt:/llave-age.txt:ro" carta-respaldo `
       sh /repo/scripts/restaurar.sh ultimo --entorno staging --llave /llave-age.txt --base $BASE2 --crear --sin-datos
     docker run --rm --network carta-restauracion -v "${PWD}:/repo" `
       -e UV_PROJECT_ENVIRONMENT=/opt/venv -e UV_LINK_MODE=copy -e PYTHONDONTWRITEBYTECODE=1 -e ENTORNO=desarrollo `
       -e "TEST_DATABASE_URL=postgresql://postgres:temporal@bd-restauracion:5432/$BASE2" `
       ghcr.io/astral-sh/uv:0.11.32-python3.12-trixie@sha256:5c14184583b8da2956605104e364053c863e4de51f8a83b230a89d50e34e9ab0 `
       sh -c "git config --global --add safe.directory /repo && cd /repo && uv sync --locked && uv run --locked pytest tests/integration -q -p no:cacheprovider"
     ```
   - **Mac / Linux:**

     ```bash
     BASE2=carta_test_restauracion_esquema_$(date +%Y%m%d)
     docker run --rm --network carta-restauracion --env-file ~/restaurar.env \
       -e PGHOST=bd-restauracion -e PGUSER=postgres -e PGPASSWORD=temporal \
       -v "$PWD":/repo:ro -v ~/llave-age.txt:/llave-age.txt:ro carta-respaldo \
       sh /repo/scripts/restaurar.sh ultimo --entorno staging --llave /llave-age.txt --base "$BASE2" --crear --sin-datos
     docker run --rm --network carta-restauracion -v "$PWD":/repo \
       -e UV_PROJECT_ENVIRONMENT=/opt/venv -e UV_LINK_MODE=copy -e PYTHONDONTWRITEBYTECODE=1 -e ENTORNO=desarrollo \
       -e "TEST_DATABASE_URL=postgresql://postgres:temporal@bd-restauracion:5432/$BASE2" \
       ghcr.io/astral-sh/uv:0.11.32-python3.12-trixie@sha256:5c14184583b8da2956605104e364053c863e4de51f8a83b230a89d50e34e9ab0 \
       sh -c "git config --global --add safe.directory /repo && cd /repo && uv sync --locked && uv run --locked pytest tests/integration -q -p no:cacheprovider"
     ```

   Debe terminar en verde (la última línea dice «2895 passed» o el número vigente). **No lo corras sobre la base del paso 8:** trae las filas reales y esas pruebas fallan por eso, no porque el respaldo esté mal. Qué dice cada comprobación: los conteos del paso 8 dicen que **los datos** volvieron (compáralos con lo que esperas de ese restaurante: mesas, platillos, personal); las pruebas del paso 9 dicen que **el esquema** del respaldo es el que espera el código. La imagen de `uv` está fijada por digest (consultado en ghcr.io el 19 de diciembre de 2026, con el mismo `uv` 0.11.32 que usan la CI y el `Dockerfile`); si en el futuro `uv sync` pide otra versión de Python, cambia la imagen siguiendo `.python-version`.
10. **Registra:** una fila en [`docs/plan/perf/restauraciones.md`](../docs/plan/perf/restauraciones.md) (fecha, entorno, fecha del respaldo, tamaño, tiempo, revisión de Alembic, pruebas sobre la copia sin datos) y, sólo entonces, marca «Una restauración de respaldo hecha y registrada» en [05 §6](../docs/plan/05_Operacion.md).
11. **Limpia:** `docker rm -f bd-restauracion` y `docker network rm carta-restauracion` (la misma orden en Windows y en Mac).

### Producción: que el respaldo del día existe

Cloudflare → **R2 Object Storage** → `carta-privado-produccion` → carpeta `respaldos/produccion/`: debe haber un archivo `.dump.age` con la fecha de hoy (el servicio `respaldo` de producción corre a las 04:00 UTC; en la guía de Railway, §E, se dio de alta con *Sync*). Si no está, abre el servicio `respaldo` de producción → **Deployments** → el último → **View Logs**. La primera restauración de la lista es la de staging; la de producción se repite con el token del bucket de producción y `--entorno produccion` cuando haya datos de un restaurante real.

### Qué hace la sesión de nube (y qué no)

La sesión puede ver, con `uv run python scripts/railway.py despliegues respaldo` y `logs respaldo`, que el respaldo de **staging** corre cada día y cuánto pesa; y probó el guion con una llave desechable de `age` y una base local ([`scripts/probar_restauracion.sh`](../scripts/probar_restauracion.sh); el resultado, en `docs/plan/perf/restauraciones.md`). No puede descifrar el respaldo real, ni ver el de producción (el *project token* de la sesión es sólo de `staging`).

## 8. Recuperar producción: la base se perdió o los datos están mal (T-4.37)

> **Con prisa, lee esto y ve a 8.1.**
> 1. **No borres nada.** En la tarjeta de la base no pulses **Restore** a secas, **Wipe** ni **Delete**. Mientras la base de antes exista, casi todo tiene remedio.
> 2. Para volver a una copia, esta guía siempre levanta **otra base al lado** y cambia la aplicación a ella. La de antes se queda quieta hasta que tú compruebes y digas que ya no hace falta.
> 3. Si algo no se ve como dice aquí, **para**: nada se pierde por parar. Abre en [claude.ai/code](https://claude.ai/code) la **sesión maestra** de Carta (la conversación que lleva el proyecto) y pega lo que ves, sin contraseñas ni llaves. No puede tocar producción, pero lee el error contigo.

**Toma papel y apunta** según salgan: la hora del daño · la versión con la que vas a encender (`v…`; si una versión nueva hizo el daño, la **anterior**) · el nombre de la **tarjeta** nueva (`Postgres-…`) · el nombre de la **base** nueva (`carta_restauracion_…`) · la **hora de la copia**, en hora de Ciudad de México.

- **La base de antes:** la tarjeta de PostgreSQL que producción usa hoy (`Postgres`, o `Postgres-…` si se quedó con sufijo).
- **La franja:** la barra de Railway, arriba del lienzo, con los cambios sin aplicar y el botón **Deploy**. Hasta que lo pulsas, nada cambia.
- **En negritas y en inglés:** los botones, como salen en pantalla.
- **[ensayo]:** la documentación de Railway no lo dice y nadie de Carta lo ha visto todavía. Si ahí ves otra cosa, no es que lo hayas hecho mal. **[supuesto]:** un cálculo a ojo.

### 8.1 ¿Qué pasó? Empieza aquí

**Paso 1. Manda esto por WhatsApp a cada restaurante abierto.** La hora: dentro de 30 minutos, y cúmplela aunque sólo sea para decir «sigo en ello».

> Hola, soy Calvin, de Carta. Carta está fallando y ya lo estoy arreglando. **Lo primero: copien en papel, o tómenle foto a la pantalla, lo que lleva cada mesa abierta. No cierren la app hasta tenerlo.** Después sigan en papel: pedidos y cuentas, con los precios de su carta impresa. Díganme cuando lo tengan copiado. Les escribo a más tardar a las __:__ para decirles cómo voy.

Para ti: volver tarda unas **2 horas** con la computadora preparada (8.14) y unas **3** sin preparar **[supuesto]**. De noche, eso es «hoy ya no vuelve».

**Paso 2. ¿Empezó justo después de publicar una versión?** Entonces, antes que nada, vuelve el código atrás: es lo más rápido, no pierde nada y muchas veces basta. Ve a **8.3**, aunque no sepas si los datos están mal.

**Paso 3. Si no**, abre en tu teléfono `https://carta.cooking/health` y `https://carta.cooking/ready` y busca tu caso:

| Qué ves | Qué es | Ve a |
|---|---|---|
| `/ready` dice `BASE_NO_DISPONIBLE` | La aplicación vive y **la base no contesta** | **8.2** |
| Las dos dicen que todo está bien (`"status":"ok"` y `"db":"ok"`), pero en **varios restaurantes** faltan o salen cambiados platillos, mesas o pedidos | **Los datos están mal** | **8.3** |
| Lo mismo, pero en **un solo restaurante** | Un restaurante perdió datos | **8.4** |
| Ninguna de las dos abre | Puede ser la base o no | Railway → proyecto **carta** → arriba, el selector en **produccion** → tarjeta de PostgreSQL. En rojo, detenida o sin un disco debajo: **8.2**. En verde (**Active**): no es la base; mira **api** → **Deployments** → el último → **View Logs** y pásaselo a la maestra |
| `/ready` dice otro código (`ALMACEN_NO_DISPONIBLE`, `ESCUCHA_DETENIDA`…) | No es la base | No es esta guía: pásaselo a la maestra |
| El proyecto **carta** ya no existe en Railway | Se perdió todo lo que vivía ahí, también sus copias | **8.2**, paso 6 |

### 8.2 La base no contesta, no arranca o perdió su disco

Los cuatro primeros pasos no pierden nada, y lo más probable es que basten.

1. **¿Es Railway?** Abre `https://status.railway.com`. Si hay un incidente en curso, espera y no levantes nada. Vuelve a mirar cada 10 minutos.
2. **¿Tiene su disco?** Railway → **carta** → selector en **produccion** → tarjeta de PostgreSQL. Debajo debe haber un disco (el *volume*: ahí viven los datos).
   - **No está el disco, o no está la tarjeta:** alguien lo borró. Busca **ya** en tu correo uno de Railway sobre el volumen borrado: trae un enlace para recuperarlo y [vale 48 horas](https://docs.railway.com/volumes/reference). Ábrelo y sigue lo que diga. Si `/ready` vuelve a decir `"db":"ok"`, ve a «Volvió» (abajo). Si no hay correo o ya pasaron las 48 horas, paso 5.
   - **Sí está:** sigue.
3. **Enciéndela otra vez.** Tarjeta de PostgreSQL → **Deployments** → el primero de la lista → botón **Restart** (si no aparece, menú **⋮** → **Redeploy**). Ojo: **Restart**, no **Restore**. El disco no se toca. Espera 2 minutos y recarga `/ready`. ¿Dice `"db":"ok"`? «Volvió». ¿Sigue igual? Paso 4.
4. **¿Está lleno el disco?** Tarjeta → **Deployments** → el primero → **View Logs**. Si lees `No space left on device`: clic en el disco → **Live Resize** → elige un tamaño mayor y confirma ([no se puede volver a encoger](https://docs.railway.com/volumes)). Repite el paso 3. Si el log dice otra cosa, pásale a la maestra las últimas 20 líneas y sigue con el paso 5 sin esperar.
5. **No arranca: hay que volver desde una copia, la más reciente que haya.** Ve a **8.5**.
6. **Sólo si se perdió el proyecto entero:** las copias de Railway se fueron con él; queda el respaldo de R2. Vuelve a montar producción con [`railway/README.md`](railway/README.md), pasos A, E, F y G, y después haz 8.6 y 8.7. Calcula un día de trabajo, no una hora **[supuesto]**.

**«Volvió»:** no se perdió nada. Abre el menú de un restaurante para comprobarlo, avisa a todos y termina aquí.

### 8.3 Los datos están mal en varios restaurantes

Un borrado, un cambio masivo equivocado, o una versión que los dañó.

1. **Apunta la hora en que empezó**, en hora de Ciudad de México: tu **hora del daño**. Pregunta a los restaurantes cuándo lo vieron bien por última vez; si fue una versión, es la hora de su despliegue en **api** → **Deployments**.
2. **¿Empezó con una versión nueva? Vuelve el código atrás.** Usa §4, «Desde GitHub» (no el botón de Railway), y regresa aquí cuando termine en verde. Espera un minuto y pide por teléfono a dos restaurantes que escaneen el QR de una mesa y te digan si ya está bien:
   - **¿Ya se ven bien?** Era el código, no los datos: **no perdiste nada**. Avisa y termina aquí.
   - **¿Siguen mal?** La versión sí escribió en la base. Sigue. Haber vuelto atrás era necesario de todos modos: si la versión dañina siguiera puesta, dañaría también la base nueva.
3. **¿De verdad hay que regresar todo?** Volver a una copia **borra todo lo que cada restaurante hizo desde la hora de esa copia**: con el respaldo de R2, desde las 22:00 de la noche anterior al daño.
   - **Sólo está mal la carta** (precios, nombres, platillos) y los pedidos, las mesas y el personal están bien: **no regreses**. Es más barato que cada dueño corrija su carta en su panel; para ver cómo estaba, haz 8.4 con cada restaurante. Mientras tanto, que cobren con su carta impresa.
   - **Están mal los pedidos, las mesas, el personal, o casi todo:** sigue.
4. **Comprueba que tienes una copia buena, antes de apagar nada.** Quieres la última de **antes** de la hora del daño, no la más reciente. Mira 8.5 y regresa.
5. **Apaga la aplicación**, para que nadie siga pidiendo sobre datos malos: es el **paso 1 de 8.7**. Antes, espera a que los restaurantes te confirmen que ya copiaron sus mesas abiertas (10 minutos como mucho): apagada, nadie puede consultarlas. Pídele también a un restaurante el enlace con el que entra su personal (`carta.cooking/staff/…`): te servirá para revisar la copia.
6. Ve a **8.5** y levanta la copia que elegiste.

Los respaldos no se pisan: el de esta noche no borra el de ayer, y cada uno se queda 30 días.

### 8.4 Sólo un restaurante perdió datos

**No regreses toda la base por uno:** los demás perderían su día. No existe un botón que devuelva sólo un restaurante; se hace a mano. Primero descarta lo fácil, porque desde la aplicación nadie puede borrar de verdad, sólo «dar de baja»:

| Qué falta | ¿Se recupera? | Cómo |
|---|---|---|
| Un platillo | Sí, en un minuto | Panel del dueño → **Menú** → «Dados de baja» → reactivar |
| Una persona del personal | Sí, en un minuto | Panel → **Personal** → «Dados de baja» → **Reactivar** |
| Un teléfono o tableta del personal | Se autoriza otra vez | Panel → **Personal** → «Aparatos autorizados» |
| Precios, nombres o descripciones que alguien cambió | Sí, a mano | La aplicación no guarda el valor anterior. Está en el PDF o la carta impresa del restaurante, o en una copia levantada al lado (abajo) |
| Un QR regenerado | **No** | El código viejo no vuelve: se imprime y se pega el nuevo |
| Pedidos, cuentas o pagos de un día | **No desde la aplicación** | Nada los borra desde Carta. Si faltan de verdad, algo escribió en la base por fuera: díselo a la maestra antes de tocar nada |

**Para ver cómo estaba su carta antes,** levanta una copia al lado y **no hagas 8.7**: la aplicación sigue con su base de siempre y nadie nota nada.

- **Con una copia de Railway** (8.5, A o B): en la tarjeta nueva, pestaña **Data** (o **Database**), abre la tabla `restaurante`, copia el `id` del afectado y busca ese id en la tabla `platillo`.
- **Con el respaldo de R2** (8.6, pasos 1 a 8): el paso 7 enseña justo esa lista, y el 8 cierra la puerta.

Lo que sea poco, se vuelve a capturar a mano en el panel. Lo que sea mucho, pídelo a la maestra: tendría que escribir un guion que pase sólo esas filas, probarlo en staging y revisarlo contigo antes de correrlo. Toma horas, no minutos, y hoy ese guion **no existe**. Al terminar, borra la tarjeta nueva como dice 8.10; ésta no tiene que esperar 7 días.

### 8.5 Elegir la copia y levantarla al lado

Usa el **primer renglón que puedas**. Para A y B, mira en Railway → **produccion** → tarjeta de la base de antes → pestaña **Backups**: si está vacía, tu camino es C: comprueba lo que dice su renglón y ve a **8.6**.

| | Copia | Se pierde lo hecho desde… | Cómo saber si la tienes |
|---|---|---|---|
| **A** | Un minuto exacto (*point-in-time recovery*, PITR) | unos minutos antes del daño | En **Backups** hay un selector de día y hora |
| **B** | Copia del disco (*volume backup*) | la hora de la copia (una al día) | En **Backups** hay una lista con fechas |
| **C** | Respaldo de Carta en R2 | las 22:00, hora de Ciudad de México, de la noche del respaldo | Dos cosas: (1) Cloudflare → **R2 Object Storage** → `carta-privado-produccion` → `respaldos/produccion/` tiene un archivo con la fecha que necesitas (la regla, en 8.6, paso 5); (2) tu **llave de `age`** está en tu gestor de contraseñas |

Las copias de **antes** de la hora del daño sirven; las de después ya lo traen dentro. Si la base murió (8.2), quieres la más nueva. **¿B y C se llevan pocas horas? Usa B**: C cuesta más tiempo del que salva.

**Apunta la hora de la copia que elijas, en hora de Ciudad de México:** la vas a escribir en el mensaje a los restaurantes. Si Railway la enseña en UTC **[ensayo]**, réstale 6: las 03:00 UTC del 22 son las **21:00 del 21**.

**¿No tienes ninguna?** No apagues ni instales nada, y no borres la base de antes: es lo único que hay. Los datos que siguen ahí se arreglan uno por uno; díselo a la maestra.

**A. Volver a un minuto exacto**

1. Pestaña **Backups** → en el selector, elige unos minutos **antes** de la hora del daño (o el último momento que ofrezca, si la base murió).
2. Pulsa **Restore to this moment**. Aparece una tarjeta **nueva**, con un nombre como `Postgres-restored-20261222-2315`. La de antes no se toca.
3. Si la nueva queda en la franja, pulsa **Deploy**. Espera a que diga **Active** y ve a «Comprueba», abajo.

**B. Volver a la copia del disco**

1. Pestaña **Backups** → en la fila de la copia que quieres, menú **⋮** → **Restore into new service** → confirma. **En el mismo menú hay un Restore a secas: ése trabaja sobre la base de antes. No lo uses.**
2. Aparece en espera una tarjeta nueva, con un nombre como `Postgres-restored-20261203-2344`. Pulsa **Deploy** en la franja, espera a que diga **Active** y ve a «Comprueba».

**¿No llega a Active en 10 minutos, o sale en rojo?** No insistas: prueba con la copia anterior y, si tampoco, con C (8.6). Deja las tarjetas fallidas; se borran al final.

**Comprueba** (A y B)

1. La tarjeta nueva tiene su propio disco debajo.
2. En su pestaña **Data** (o **Database**), la tabla `restaurante` trae a tus restaurantes. Si el problema eran los precios, mira la columna `precio` de `platillo`. Si no es lo que esperabas, no pasa nada: la aplicación todavía no usa esta base. Prueba con otra copia.
3. En **Variables** de la tarjeta nueva, pulsa el ojo de `PGHOST`: debe llevar el nombre de la tarjeta **nueva**, en minúsculas y terminado en `.railway.internal` **[ensayo]**. Si lleva el de la base de antes, la aplicación volvería a la de antes: apúntalo, y en 8.7, paso 2, usa «Dos casos raros».
4. **Sólo si vas a encender `v0.1.0`:** corre su SQL (§4, «Rollback a `v0.1.0`», pasos 2 a 4) en la tarjeta **nueva**.
5. **Apunta el nombre exacto de la tarjeta nueva** y ve a **8.7**.

### 8.6 El respaldo de R2, desde tu computadora

Es el camino más largo, y el único que no depende de que Railway conserve algo. Hace falta una terminal porque el archivo está cifrado y **tu llave de `age` nunca sube a un servidor**.

**¿Es la primera vez en esta computadora?** Haz primero los pasos 1 a 5 de §7 («Una sola vez»), **sólo esos cinco**, y regresa aquí: es una hora **[supuesto]**. En §7 se habla de staging; tú usa el archivo `restaurar-produccion.env` y un token que alcance `carta-privado-produccion`.

Cada bloque se copia y se pega en la terminal. Si hay que cambiarle algo, hazlo antes en el Bloc de notas. Después de pegar, pulsa **Enter**. **No cierres la ventana** hasta el paso 8: si se cierra, abre otra y repite la línea `cd` del paso 1, el 4 y el 5.

1. **Prepara la herramienta.** Abre Docker Desktop y espera **Engine running**. Abre **PowerShell** (menú Inicio) y pega:

   ```powershell
   cd "$env:USERPROFILE\carta-restaurar"
   docker build -t carta-respaldo deploy/respaldo
   ```

   Tarda uno o dos minutos y debe terminar sin líneas de `ERROR`. Si bajaste la carpeta con Git hace días, corre antes `git pull`. Si dice que no encuentra el *daemon* o el *engine*, Docker Desktop no está abierto.

   <details><summary>Mac o Linux</summary>

   ```bash
   cd ~/carta-restaurar
   docker build -t carta-respaldo deploy/respaldo
   ```
   </details>
2. **Crea la base nueva, vacía.** Railway → selector en **produccion** → **+ New** → **Database** → **Add PostgreSQL**. Sale una tarjeta con sufijo, por ejemplo `Postgres-k3x9`. **Apunta su nombre exacto y no lo cambies.** Pulsa **Deploy** en la franja y espera **Active**, con su disco debajo.
   - Mira **Settings** → **Source**: la imagen debe terminar en `:18` **[ensayo]**. Si termina en otro número, para y pásaselo a la maestra: el respaldo de cada noche se hace con la versión 18 y no podría leer esa base.
3. **Ábrele una puerta a internet, sólo por un rato.** Tarjeta **nueva** → **Settings** → **Networking** → **Public Access** → actívalo. Sale una dirección como `algo.proxy.rlwy.net:12345`: lo de antes de los dos puntos es el **host**; el número, el **puerto**.
4. **Escribe a qué base te conectas.** Cambia el host y el puerto por los del paso 3 y pega estas tres líneas:

   ```powershell
   $env:PGHOST = "algo.proxy.rlwy.net"
   $env:PGPORT = "12345"
   $BASE = "carta_restauracion_" + (Get-Date -Format yyyyMMdd)
   ```

   Después pega **sola** esta otra y pulsa Enter. Se queda esperando:

   ```powershell
   $env:PGPASSWORD = Read-Host "Contraseña"
   ```

   Ahora ve a Railway, tarjeta nueva → **Variables** → `PGPASSWORD` → copiar. Vuelve a la terminal, pégala y pulsa Enter. No la pegues en ningún chat.

   No cambies el nombre `carta_restauracion_…`, y nunca le pongas la palabra `test`: las pruebas del proyecto vacían las bases que la llevan.

   <details><summary>Mac o Linux</summary>

   ```bash
   export PGHOST=algo.proxy.rlwy.net
   export PGPORT=12345
   BASE=carta_restauracion_$(date +%Y%m%d)
   ```

   Después, sola, esta otra (al pegar la contraseña no se ve nada; es normal):

   ```bash
   read -rs PGPASSWORD && export PGPASSWORD
   ```
   </details>
5. **Elige el respaldo y escribe su fecha.** Cada archivo se hace a las 22:00 de Ciudad de México y lleva la fecha del **día siguiente**. La regla, en hora de Ciudad de México:

   | Tu caso | Fecha que escribes | Ejemplo |
   |---|---|---|
   | La base se perdió (8.2) | la palabra `ultimo` | |
   | El daño empezó **antes de las 22:00** | la **de ese mismo día** | Daño el 21 a las 15:00 → `2026-12-21`, que se hizo el 20 a las 22:00 |
   | El daño empezó **después de las 22:00** | la **del día siguiente** | Daño el 21 a las 23:30 → `2026-12-22`, que se hizo el 21 a las 22:00 |

   Si fue casi a las 22:00, usa la del mismo día. **Si vienes de 8.3 o de 8.4, nunca escribas `ultimo`:** a las 22:00 de hoy el último ya trae el daño dentro. Cambia la fecha y pega:

   ```powershell
   $FECHA = "AAAA-MM-DD"
   ```

   <details><summary>Mac o Linux</summary>

   ```bash
   FECHA=AAAA-MM-DD
   ```
   </details>
6. **Restaura.** Este bloque se pega tal cual:

   ```powershell
   docker run --rm --env-file "$env:USERPROFILE\restaurar-produccion.env" `
     -e PGHOST -e PGPORT -e PGPASSWORD -e PGUSER=postgres -e PGSSLMODE=require `
     -v "${PWD}:/repo:ro" -v "$env:USERPROFILE\llave-age.txt:/llave-age.txt:ro" carta-respaldo `
     sh /repo/scripts/restaurar.sh $FECHA --entorno produccion --llave /llave-age.txt --base $BASE --crear
   ```

   <details><summary>Mac o Linux</summary>

   ```bash
   docker run --rm --env-file ~/restaurar-produccion.env \
     -e PGHOST -e PGPORT -e PGPASSWORD -e PGUSER=postgres -e PGSSLMODE=require \
     -v "$PWD":/repo:ro -v ~/llave-age.txt:/llave-age.txt:ro carta-respaldo \
     sh /repo/scripts/restaurar.sh "$FECHA" --entorno produccion --llave /llave-age.txt --base "$BASE" --crear
   ```
   </details>

   Puede pasar un minuto o más sin que se mueva nada. **Bien:** ves «restaurar: listo en N s … base carta_restauracion_…», una línea `alembic: …` y una lista de tablas con cuántas filas trae cada una. **Apunta el nombre de la base.** Lee también la línea «bajando …»: es el archivo que usó, y la hora de la copia son las 22:00 del día anterior a su fecha. Si falla, no quedó nada a medias y puedes repetir:

   | Mensaje | Qué hacer |
   |---|---|
   | «la fecha debe ser AAAA-MM-DD o ultimo» | Te faltó cambiar la fecha del paso 5 |
   | «no pude conectarme al servidor de PostgreSQL» | Host, puerto o contraseña mal copiados, o la puerta del paso 3 no está abierta. Repite el paso 4 |
   | «no pude listar r2:…» | El token de R2 o el nombre del bucket en `restaurar-produccion.env` |
   | «no hay respaldo de '…'» | Ese día no hubo archivo: usa la fecha anterior |
   | «la llave no existe o no se puede leer» | El archivo no se llama `llave-age.txt` o no está en tu carpeta personal. Docker crea ahí una **carpeta** con ese nombre cuando no lo encuentra: bórrala, guarda el archivo (§7, paso 5) y repite |
   | «la llave no abre el archivo» | `llave-age.txt` no es la llave correcta, o se guardó incompleta |
   | «ya tiene tablas» | Ya habías restaurado en esa base. Pega `$BASE = $BASE + "_b"` (Mac: `BASE=${BASE}_b`) y repite el paso 6 |
   | «finales de línea de Windows» | Borra la carpeta `carta-restaurar` y bájala otra vez (§7, paso 2) |

   Si los acentos salen como letras raras, es la ventana de Windows, no un fallo.
7. **Mira que lo de adentro esté bien.** Los conteos no enseñan un precio equivocado. En vez de `la-ceiba`, escribe el final del enlace del personal de un restaurante que conozcas (`carta.cooking/staff/…`) y pega, en Windows o en Mac:

   ```text
   docker run --rm -e PGHOST -e PGPORT -e PGPASSWORD -e PGUSER=postgres -e PGSSLMODE=require -v "${PWD}:/repo:ro" -w /repo/deploy/recuperacion carta-respaldo psql -d "$BASE" -v restaurante=la-ceiba -P pager=off -f carta_de_antes.sql
   ```

   Sale su carta: categoría, platillo, precio y si estaba agotado. Si no sale ningún renglón, ese nombre no existe en la copia: revísalo. ¿Está mal? Elige una fecha anterior (paso 5): el renglón «ya tiene tablas» del paso 6 dice cómo repetir sin borrar nada.
   - **Sólo si vas a encender `v0.1.0`:** la copia puede traer mesas que esa versión no entiende (§4, «Rollback a `v0.1.0`»). Pega también esto; responde un solo renglón de números. Si dice que una columna no existe, la copia es más vieja y no hace falta:

     ```text
     docker run --rm -e PGHOST -e PGPORT -e PGPASSWORD -e PGUSER=postgres -e PGSSLMODE=require -v "${PWD}:/repo:ro" -w /repo/deploy/rollback carta-respaldo psql -d "$BASE" -P pager=off -f v0.1.0.sql
     ```
8. **Cierra la puerta.** Tarjeta nueva → **Settings** → **Networking** → quita **Public Access** (papelera o **Remove** **[ensayo]**). La dirección `…proxy.rlwy.net` debe desaparecer; la aplicación no la necesita, habla con la base por dentro. Cierra la ventana de PowerShell: con ella se va la contraseña.
9. Ve a **8.7**. No te asustes si la pestaña **Data** de la tarjeta nueva sale vacía: enseña otra base (`railway`) del mismo servidor. La tuya es `carta_restauracion_…`, y la acabas de ver en el paso 7.

### 8.7 Cambiar la aplicación a la base nueva

**Dos servicios usan la base: `api` y `respaldo`.** Si olvidas el segundo, la aplicación funciona, pero cada noche se respalda la base vieja.

1. **Apaga la aplicación** (si no lo hiciste ya en 8.3). Railway → **produccion** → **api** → **Deployments**. **Apunta la versión** del despliegue activo: empieza por `v`, como `v0.2.0`. (Si no la ves: GitHub → **Releases**, la de arriba; o la siguiente, si volviste el código atrás.) En ese despliegue, menú **⋮** → **Remove** → confirma. Quita la versión que corre, no el servicio ni sus variables. Bien: `https://carta.cooking/ready` da una página de error. Los comensales que ya tenían el menú abierto lo siguen viendo, con los precios que tenía. **¿Te mandó aquí 8.3? Regresa a su paso 6.**
2. **Prepara el valor nuevo** en el Bloc de notas, con los nombres que apuntaste:
   - **Si vienes de A o B** (la tarjeta se llama, por ejemplo, `Postgres-restored-20261203-2344`):

     ```text
     ${{Postgres-restored-20261203-2344.DATABASE_URL}}
     ```
   - **Si vienes de R2** (tarjeta `Postgres-k3x9`, base `carta_restauracion_20261222`). Es **una sola línea**; el nombre de la tarjeta va cuatro veces y el de la base, al final:

     ```text
     postgresql://${{Postgres-k3x9.PGUSER}}:${{Postgres-k3x9.PGPASSWORD}}@${{Postgres-k3x9.PGHOST}}:${{Postgres-k3x9.PGPORT}}/carta_restauracion_20261222
     ```

     Aquí **no** sirve `${{Postgres-k3x9.DATABASE_URL}}`: apunta a la base `railway`, que está vacía, y la aplicación encendería sin ningún restaurante.
   - **Dos casos raros con A o B.** Si `PGHOST` no era el de la nueva (8.5, «Comprueba»), usa la línea larga con `RAILWAY_PRIVATE_DOMAIN` en lugar de `PGHOST` y `railway` al final **[ensayo]**. Si el valor que hay hoy en `DATABASE_URL` termina en `/carta_restauracion_…` (ya hubo otra recuperación), usa la línea larga y termínala con ese mismo nombre.
3. **Copia primero el valor que hay hoy** en **api** → **Variables** → `DATABASE_URL` (algo como `${{Postgres.DATABASE_URL}}`) y guárdalo en el Bloc de notas: es tu camino de regreso. Después, en esa variable, **⋮** → **Edit** → borra, pega el valor nuevo y guarda. Haz **exactamente lo mismo** en **respaldo** → **Variables**.
   - Pulsa el ojo de `DATABASE_URL`: cada `${{…}}` debe salir cambiado por su valor **[ensayo]**. Si uno sale tal cual o vacío, el nombre de la tarjeta está mal escrito.
4. **Aplica.** En la franja de cambios pendientes, **Details**: deben salir **dos** cambios, uno en `api` y otro en `respaldo`. Si hay otro que no hiciste tú, para y averigua qué es antes de aplicarlo. Pulsa **Deploy**. Si `api` empieza a encender, espera a que termine; si en 2 minutos no se mueve, sigue: es normal.
5. **Enciende la aplicación con la versión que apuntaste. Si el daño empezó con una versión nueva, es la anterior, nunca la que lo hizo:** repetiría el daño sobre la base nueva. GitHub → repositorio **carta** → **Actions** → **Despliegue a producción** → **Run workflow** → en `etiqueta`, esa versión → **Run workflow**. Abre la corrida que aparece → **Review deployments** → marca `produccion` → **Approve and deploy**. Hazlo aunque `api` ya haya encendido sola: así sabes qué versión corre, y el trabajo «Prueba de humo» comprueba que la base contesta. Si a la base le faltan migraciones, la aplicación se las aplica al encender.
   - Todo en verde: paso 6.
   - En rojo: **api** → **Deployments** → el último → **View Logs**. Si lees `password authentication failed`, `does not exist` o `could not translate host name`, el valor del paso 2 está mal: corrígelo en los dos servicios y repite 4 y 5. Si son entre las 21:50 y las 22:20, espera a las 22:20 y repite el 5: a esa hora corre el respaldo y puede detener una migración. Otra cosa: a la maestra. Si sólo sale en rojo «Prueba de humo», abre `/ready`: si dice `"db":"ok"`, sigue; si no, trátalo igual que lo anterior.
6. **Comprueba:** `https://carta.cooking/ready` dice `"db":"ok"`. Llama a un restaurante y pide dos cosas: que escaneen el QR de una mesa y te lean **el nombre y dos precios**, y que un mesero entre a la app y vea sus mesas. ¿Ya cerraron todos? Basta con `/ready` y lo que viste en la copia; llama antes de que abran. Si te dicen que sale «Todavía no tienes un restaurante» o un menú que no abre en ninguno, apuntaste a una base vacía: revisa el paso 2.
7. Avisa a los restaurantes (mensaje de 8.8) y sigue con **8.10**.

> **Desde ahora, no uses el botón Rollback de Railway con un despliegue anterior a este cambio.** Ese botón [también regresa las variables](https://docs.railway.com/deployments/deployment-actions): la aplicación volvería a la base de antes sin avisar. Para volver el código atrás, usa §4, «Desde GitHub».

**Regresar a la base de antes** (te equivocaste de copia, o es el final del ensayo): repite los pasos 1 a 6 con el valor que guardaste en el paso 3, en los dos servicios. `/ready` contesta igual de bien con cualquiera de las dos: para saber en cuál estás, mira un precio que sea distinto. Lo que se haya escrito mientras tanto en la nueva se queda en la nueva.

### 8.8 Qué se perdió y qué decirle a cada restaurante

La base vuelve a ser **exactamente** la de la hora de la copia. Lo de después no está, y **lo que se había quitado vuelve**. Esto segundo es lo que nadie espera:

| Después de la copia, alguien… | Ahora | Qué se hace |
|---|---|---|
| Dio de baja a una persona | **Esa persona puede volver a entrar** | El dueño la da de baja otra vez. **Es lo primero** |
| Dio de baja un teléfono (perdido o robado) | **Ese teléfono vuelve a entrar** | El dueño lo da de baja otra vez. **Es lo primero** |
| Pidió que se borraran sus datos | **Los datos vuelven** | Bórralos otra vez el mismo día |
| Cambió un precio o agregó un platillo | Está el precio de antes; el platillo no existe | El dueño lo cambia otra vez, **antes de abrir** |
| Tomó pedidos, cerró cuentas, validó pagos | No constan | Se quedan en papel. No se vuelven a capturar |
| Cerró una mesa que a esa hora estaba abierta | La mesa sale **abierta otra vez**, con lo que tenía | Sin consumo: el personal la abre y toca **Liberar la mesa**. Con consumo: sólo el dueño, en su panel → **Pedidos** → la mesa → **Liberar con cargos** |
| Cambió un PIN | Vale el PIN viejo | El dueño lo reasigna |
| Dio de alta a una persona o un aparato | No existe | Se da de alta otra vez; el aparato pide un código nuevo |
| Regeneró el QR de una mesa | El QR nuevo no abre; **el viejo sí** | Se regenera otra vez y se imprime. Tirar los dos impresos |
| Agregó mesas | No existen, y su QR da «No encontramos esta mesa» | Se agregan otra vez; el QR es otro: se imprime |
| Creó su restaurante | No existe. El dueño ve «Todavía no tienes un restaurante» | Llámalo: que no toque «Crear mi restaurante» hasta hablar contigo. Se da de alta otra vez, con tu ayuda |

Las fotos y los PDF no se pierden: viven en R2, no en la base.

**El mensaje de vuelta** (llena los espacios con la hora de la copia, **en hora de Ciudad de México**). El punto 1 no puede esperar: si no te contestan, llama.

> Carta ya funciona. Tuve que volver a una copia de seguridad del ___ a las __:__, así que lo que se hizo en Carta después de esa hora no está. Les pido esto, en orden:
> 1. Si después de esa hora dieron de baja a una persona o a un teléfono, háganlo **otra vez ahora**: puede volver a entrar.
> 2. Cierren la app en cada teléfono y tableta y ábranla otra vez. Si pide PIN, es el que tenían a esa hora. Si muestra un código, el dueño lo aprueba en su panel → Personal → Aparatos autorizados.
> 3. Revisen los precios y los platillos agotados antes de servir.
> 4. Verán abiertas mesas que ya se habían ido. Las vacías las libera cualquier mesero («Liberar la mesa»). Las que traen consumo las libera el dueño en su panel → Pedidos («Liberar con cargos»).
> 5. Si imprimieron QR nuevos después de esa hora, no los usen todavía: les digo cuáles reimprimir.
>
> Los pedidos que tomaron en papel se quedan en papel; no hay que capturarlos. Perdón por la molestia.

**Las cuentas exactas de cada restaurante** (opcional, otro día, y sólo si la base de antes todavía abre). [`recuperacion/que_se_perdio.sql`](recuperacion/que_se_perdio.sql) dice cuántas comandas, pagos, mesas, platillos, personas y aparatos cambiaron en cada uno después de la copia. Sólo lee, y no enseña nombres de personas. La hora de la copia va en UTC (la de Ciudad de México más 6): la del archivo `2026-12-22T040015Z` se escribe `2026-12-22T04:00:15Z`.

- **Sin terminal:** en GitHub abre ese archivo → **Copy raw file**. En Railway, tarjeta de la base **de antes** → **Data** → **Query** (si no aparece, §4 dice cómo encenderlo, en el paso 3 de «Rollback a `v0.1.0`»). Pega, cambia `:'corte'` por la hora **entre comillas simples** (`'2026-12-22T04:00:15Z'`) y pulsa **Run**.
- **Con terminal:** abre una terminal, repite la línea `cd` de 8.6, paso 1, y abre la puerta de la base **de antes** (8.6, pasos 3 y 4), pega esto en una sola línea con tu hora, y ciérrala (8.6, paso 8). Si la de antes ya venía de otra recuperación, pon su nombre (`carta_restauracion_…`) en lugar de `railway`:

  ```text
  docker run --rm -e PGHOST -e PGPORT -e PGPASSWORD -e PGUSER=postgres -e PGDATABASE=railway -e PGSSLMODE=require -v "${PWD}:/repo:ro" -w /repo/deploy/recuperacion carta-respaldo psql -P pager=off -v corte=2026-12-22T04:00:15Z -f que_se_perdio.sql
  ```

No cuenta las mesas nuevas ni los cambios en Ajustes: pregúntaselos al dueño.

### 8.9 Qué le pasa a quien tiene la aplicación abierta

Para contestar el teléfono; aquí no hay nada que hacer. Comprobado con las mismas cookies de los teléfonos antes y después de volver a una copia ([`scripts/dia_perdido.py`](../scripts/dia_perdido.py), corrida en [`restauraciones.md` §2](../docs/plan/perf/restauraciones.md)); los textos son los de la aplicación.

**Mientras está apagada**

| Quién | Qué ve |
|---|---|
| Comensal con la mesa abierta | Lo último que tenía y «Estamos teniendo un problema de nuestro lado. Seguimos intentando.» |
| Comensal que escanea | «Algo salió mal», con **Reintentar**. O bien «Este menú ya no está disponible»: depende del error que dé Railway **[ensayo]** |
| Mesero o capitán | Sus mesas como estaban y «El servidor no responde. Reintentando…». O bien sale a la entrada con «No encontramos este restaurante» **[ensayo]**: su enlace está bien, que no lo cambie |
| Dueño | «No pudimos cargar tu panel» |

**Al volver**

| Quién | Qué le pasa |
|---|---|
| Comensal que ya estaba en su mesa a la hora de la copia | Sigue dentro, con su pedido como estaba a esa hora |
| Comensal que llegó después a una mesa que ya estaba abierta | Vuelve a ver el menú; para pedir, el mesero le da la entrada otra vez |
| Comensal de una mesa que se abrió después | «La mesa se cerró», con **Abrir la mesa de nuevo** |
| Mesero en un aparato que ya estaba autorizado | Sigue dentro. Si le cambiaron el PIN después, vale el de antes |
| Aparato autorizado después de la copia | «Este aparato no está autorizado», con un código. El dueño lo aprueba en Personal → Aparatos autorizados |
| **Todos** los aparatos, si la copia tiene **más de 3 días** | Lo mismo: hay que autorizarlos todos otra vez (la autorización vence a los 3 días sin uso) |
| Un teléfono que repite un pedido que se quedó a medias | No se manda dos veces |
| Dueño | Entra con su cuenta de siempre. Si su restaurante es posterior a la copia, ve «Todavía no tienes un restaurante»: **que no toque «Crear mi restaurante» hasta hablar contigo** |

Las líneas de avisos en vivo se vuelven a abrir solas. No cambies `SECRET_KEY`: echaría a todo el mundo.

### 8.10 Comprueba todo antes de borrar nada

**El mismo día:**

- [ ] `https://carta.cooking/ready` dice `"db":"ok"`.
- [ ] **Cada** restaurante confirmó que su menú abre desde el QR, con sus precios.
- [ ] En un restaurante, de principio a fin: un comensal entra con las 6 cifras que le da el mesero, pide, el mesero lo atiende, y la cuenta se cierra.
- [ ] Cada dueño contestó y repitió sus bajas (personas y aparatos).
- [ ] La puerta está cerrada: ninguna de las dos bases tiene **Public Access** en **Settings → Networking**.
- [ ] `api` y `respaldo` tienen **el mismo** `DATABASE_URL`.
- [ ] Si la base de antes tenía copias en **Backups**, la nueva también. Compruébalo en su pestaña **Backups** y, si no salen, enciéndelas con el mismo horario: puede nacer sin ellas **[ensayo]**.

**Al día siguiente:**

- [ ] En R2, `respaldos/produccion/` tiene un archivo **hecho después de que encendiste la base nueva** (se hacen a las 22:00 de Ciudad de México y llevan la fecha del día siguiente). Uno anterior es de la base vieja y no cuenta. **Hasta que exista, la base nueva no tiene copia.** Si no llega: **respaldo** → **Deployments** → **View Logs**.
- [ ] Le contaste a la maestra qué pasó y a qué hora, para que escriba el incidente en `docs/incidentes/`. Dile también cómo se llaman la tarjeta y la base nuevas (no las renombres), para corregir [`railway/README.md`](railway/README.md) §E.

**Cuándo borrar la base de antes.** Cuando todo lo de arriba esté marcado, hayan pasado al menos **7 días** **[supuesto]** y **tú** lo digas. Se cobra mientras exista.

1. **Primero sólo apágala:** tarjeta de antes → **Deployments** → **⋮** → **Remove**. Su disco se queda.
2. **Espera a la mañana siguiente.** Comprueba que Carta funciona y que llegó a R2 el archivo de esa noche. Ésa es la prueba de que ni `api` ni `respaldo` la usan: con las dos bases encendidas, un `respaldo` que siguiera en la de antes también habría dejado su archivo.
3. **Bórrala:** tarjeta de antes → **Settings** → **Danger** → **Delete Service**. **Lee el nombre dos veces:** la que se borra es la que no aparece en `DATABASE_URL`. Si su disco se queda suelto en el lienzo **[ensayo]**, bórralo también: se sigue cobrando. Con ella se van sus copias de Railway; las de R2 se quedan.

---

**Hasta aquí la emergencia. Lo que sigue es para un día tranquilo.**

### 8.11 Cuánto tarda

**Objetivo: volver en 2 horas o menos, con todo lo de 8.14 listo.** El tiempo de máquina está medido y es poco. Lo demás es juicio hasta que lo mida el ensayo.

| Parte | Tiempo | De dónde sale |
|---|---|---|
| Bajar, descifrar y restaurar desde R2 una base de 171 MB | 51 s, más lo que tarde en subir 116 MB: 1.5 min a 10 Mbps | Medido en local con 100 ms de ida y vuelta añadidos [supuesto]; la subida es una cuenta, no una medición. Tabla en [`restauraciones.md` §5](../docs/plan/perf/restauraciones.md) |
| Encender la aplicación con el workflow | 1 a 2 min, más tu aprobación | Medido: los trabajos de las tres últimas publicaciones suman 62, 102 y 79 s hasta la prueba de humo (corridas de `deploy.yml` del 11 y 13 de noviembre y del 6 de diciembre de 2026). Una construcción desde cero tarda más: 3 a 6 min ([`railway/README.md`](railway/README.md) §C) |
| Que Railway levante la copia (A, B) o una base vacía (C) | 5 min | **[supuesto]**: lo mide el ensayo |
| Entender qué pasó, elegir la copia, cambiar variables y comprobar | 45 min | **[supuesto]**: lo mide el ensayo |
| Preparar la computadora, si no lo habías hecho | 1 hora | **[supuesto]**: lo mide la primera restauración (§7) |

**Cuánto se pierde:** con R2 o la copia diaria del disco, hasta 24 horas; si la de anoche falló, hasta 48. Con PITR, minutos (Railway no publica una cifra).

### 8.12 La versión del código y la de la base

En los dos primeros casos no tienes que hacer nada especial; los dos se ejecutaron en local con [`scripts/probar_restauracion.sh`](../scripts/probar_restauracion.sh).

| Caso | Qué pasa |
|---|---|
| **La copia es más vieja que la versión que corre** (lo normal si publicaste después) | Al encender, la aplicación pone la base al día ella sola, antes de atender a nadie |
| **La copia es más nueva que la versión que corre** (volviste el código atrás) | La aplicación avisa en el log «la base va por delante del código», no toca la base y enciende. Es lo mismo que en cualquier rollback (§4) |
| **La versión que corre es la que dañó los datos** | No la enciendas sobre la copia: repetiría el daño. Usa la etiqueta anterior (8.3, paso 2) |

### 8.13 Qué ofrece Railway, comparado con nuestro respaldo

Documentación oficial leída el **22 de diciembre de 2026**. Encender algo de esto cuesta dinero: lo decide Calvin (registro de decisiones), no esta guía.

| | Respaldo de Carta (R2) | Copia del disco ([Volume backups](https://docs.railway.com/volumes/backups)) | Minuto exacto ([PITR](https://docs.railway.com/volumes/point-in-time-recovery)) |
|---|---|---|---|
| **Estado hoy** | Encendido: en staging se ha visto llegar cada día; en producción falta comprobarlo (pendiente P9) | No consta | No consta |
| **Cada cuánto** | Diario, 04:00 UTC | Diario, semanal o mensual, a elegir (se pueden combinar), y a mano (hasta 10) | Continuo, desde que se enciende |
| **Cuánto se guarda** | 30 días | 6, 27 y 89 días, según el horario | 4 copias completas semanales: unas 4 semanas |
| **Se pierde** | Hasta 24 h | Hasta 24 h | Minutos (sin cifra publicada) |
| **Al restaurar, ¿la base de antes queda igual?** | Sí: siempre a una base vacía | Sí con **Restore into new service**. Con **Restore** a secas, no | Sí: siempre crea un servicio nuevo |
| **Sobrevive a que se borre el disco, el servicio o el proyecto** | **Sí** | No | Sin aclarar |
| **Hace falta** | Computadora con Docker, llave de `age` | Sólo el panel | Sólo el panel |
| **Plan** | Cualquiera | Nacen encendidas en Pro; en Hobby, sin aclarar si se pueden encender | Sin aclarar |
| **Costo** | 0: treinta archivos de 0.2 MB (staging, 19 de diciembre) caben en los [10 GB gratuitos de R2](../docs/plan/02_Arquitectura_v1.md) | Como el disco: [0.15 USD por GB al mes](https://docs.railway.com/pricing/plans), y sólo se guarda lo que cambia | El almacenamiento, a [0.015 USD por GB al mes](https://docs.railway.com/storage-buckets/billing), y la salida de red de la base hacia él, a 0.05 USD por GB. Una base sin movimiento, «casi gratis» |

**Se complementan:** A y B vuelven sin terminal; R2 es el único que no vive dentro de Railway.

**Datos por conseguir en el panel** (Railway → tarjeta de PostgreSQL → **Backups**; los apunta quien haga el ensayo): qué plan tiene la cuenta; si con ese plan deja encender los horarios y **Enable PITR**; el tamaño del disco; y si el costo de las copias entra en los 5 USD de uso incluidos en Hobby. Encender PITR **reinicia la base**: se hace fuera de horas de servicio.

La documentación se contradice sobre qué pasa con las copias más nuevas al usar **Restore** a secas ([una página](https://docs.railway.com/volumes/backups) dice que se conservan; [otra](https://railway.com/guides/postgres-backups-restores), que se borran). Por eso aquí no se usa. Tampoco `railway postgres pitr backup restore`, que escribe encima.

### 8.14 Antes de que pase: qué tener listo, y el ensayo en staging

**Qué tener listo** (una vez):

- [ ] Lo de «Una sola vez» de §7 en tu computadora, con el archivo `restaurar-produccion.env`.
- [ ] La llave de `age` en tu gestor de contraseñas **y** en un segundo lugar fuera de tu computadora. Sin ella, los respaldos de R2 no se abren y no hay forma de recuperarla.
- [ ] El teléfono de cada dueño, fuera de Carta.
- [ ] El nombre exacto de la base de producción (`Postgres` o `Postgres-…`), apuntado.
- [ ] Visto en R2 que `respaldos/produccion/` tiene el archivo de cada día (§7, «Producción»).
- [ ] Decidido si se encienden las copias de Railway (8.13).

**El ensayo.** Hazlo **el mismo día** que la primera restauración real (§7), y **ésa primero**: usa las mismas piezas sin tocar nada que esté en uso, así que si falla Docker, la llave o el token, se descubre ahí. Reserva una tarde: unas 3 horas entre los dos **[supuesto]**. Avisa a la maestra: mientras dura, nadie más usa staging. Necesitas dos teléfonos y tu computadora.

1. **La tarde anterior, antes de las 22:00,** en el restaurante de prueba de staging: autoriza un aparato y entra con un PIN; en otro teléfono, entra a una mesa y manda un pedido. Déjalos abiertos. Eso es lo que **sí** debe volver.
2. **El día del ensayo,** haz la primera restauración real: §7, pasos 1 a 8. Deja el 9, el 10 y el 11 para el final.
3. **Haz los cambios que se van a perder,** en staging: baja un precio, da de baja a una persona, autoriza un segundo aparato (el navegador de tu computadora, abriendo el enlace del personal) y manda **otra ronda** desde el teléfono que dejaste en la mesa. Apúntalos.
4. **Abre la tabla** de [`restauraciones.md` §6](../docs/plan/perf/restauraciones.md) y tenla a la vista: dice qué hora apuntar en cada paso y qué preguntas **[ensayo]** contestar. Apunta en papel; al final se lo dictas a la maestra.
5. **Haz 8.6 en staging.** El selector de Railway, en **staging**. En el paso 5 escribe `ultimo`. En lugar del bloque del paso 6, pega éste. Los conteos deben ser los mismos que salieron en la primera restauración:

   ```powershell
   docker run --rm --env-file "$env:USERPROFILE\restaurar.env" `
     -e PGHOST -e PGPORT -e PGPASSWORD -e PGUSER=postgres -e PGSSLMODE=require `
     -v "${PWD}:/repo:ro" -v "$env:USERPROFILE\llave-age.txt:/llave-age.txt:ro" carta-respaldo `
     sh /repo/scripts/restaurar.sh $FECHA --entorno staging --llave /llave-age.txt --base $BASE --crear
   ```

   <details><summary>Mac o Linux</summary>

   ```bash
   docker run --rm --env-file ~/restaurar.env \
     -e PGHOST -e PGPORT -e PGPASSWORD -e PGUSER=postgres -e PGSSLMODE=require \
     -v "$PWD":/repo:ro -v ~/llave-age.txt:/llave-age.txt:ro carta-respaldo \
     sh /repo/scripts/restaurar.sh "$FECHA" --entorno staging --llave /llave-age.txt --base "$BASE" --crear
   ```
   </details>
6. **Haz 8.7 en staging,** con `https://staging.carta.cooking` y estos cambios:
   - Paso 1: no hay versión que apuntar, staging sigue a `master`. **Con la aplicación ya apagada, para y mira los dos teléfonos:** compáralos con «Mientras está apagada», de 8.9. Escanea también un QR con el del personal, en otra pestaña.
   - Paso 4: en staging, **Deploy** enciende `api` sola, en 3 a 6 minutos. Si no se mueve: **Deployments** → **⋮** → **Redeploy**.
   - Paso 5: **no se hace**. Ese workflow es sólo de producción.
   - Paso 7: **no mandes ningún mensaje.**
7. **Comprueba.** Los dos teléfonos de la tarde anterior siguen dentro, con el primer pedido. Lo del paso 3 no está, y la persona dada de baja volvió (8.8 y 8.9). De 8.10 haz sólo: `/ready`, el pedido de principio a fin, la puerta cerrada y las dos `DATABASE_URL` iguales. Corre también `que_se_perdio.sql` sin terminal (8.8), sobre la base de antes: deben salir tus cambios.
8. **Regresa staging a su base de siempre:** el final de 8.7, «Regresar a la base de antes». Sabrás que volviste porque reaparece el precio que bajaste. Después deshaz lo del paso 3: sube el precio, reactiva a la persona, da de baja el segundo aparato y libera la mesa.
9. **Prueba la copia del disco,** si quieres y el plan lo deja: en `Postgres` de **staging** → **Backups**, crea una a mano. Se cobra mientras exista (0.15 USD por GB al mes, 8.13). Es el camino B, el que usarías primero en una emergencia. Con ella haz sólo 8.5, B, con el reloj en la mano, y no cambies la aplicación.
10. **Limpia.** Comprueba que el selector dice **staging**. Borra las tarjetas nuevas (**Settings** → **Danger** → **Delete Service**; lee el nombre dos veces) y la copia hecha a mano. `Postgres` no debe tener **Public Access**. Termina los pasos 9 a 11 de §7.

**Lo que el ensayo no prueba:** encender producción con el workflow desde cero (se usa en cada publicación), que `respaldo` respalde la base nueva (corre a las 22:00) y lo que tardas con gente esperando. Repítelo cada 6 meses o cuando cambie esta guía **[supuesto]**.
